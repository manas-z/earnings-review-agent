import { Annotation, Command, END, START, StateGraph, interrupt } from '@langchain/langgraph';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { asClaim, factsFrom, ollamaDraft, verify } from './facts.mjs';

const State = Annotation.Root({
  source: Annotation(), mode: Annotation(), facts: Annotation(), draft: Annotation(),
  verification: Annotation(), events: Annotation({reducer: (old, next) => [...old, ...next], default: () => []}),
  decision: Annotation(), final: Annotation(), modelError: Annotation(),
});

export function createWorkflow(filename = ':memory:', draftWithModel = ollamaDraft) {
  const checkpointer = SqliteSaver.fromConnString(filename);
  const graph = new StateGraph(State)
    .addNode('extract', state => ({facts: factsFrom(state.source), events: ['Read quarterly statement and release highlights']}))
    .addNode('draft_brief', async ({source, facts, mode}) => {
      if (mode === 'example') {
        const swap = facts.find(fact => fact.id === 'revenue-cc');
        const draft = facts.filter(fact => fact.value !== null).map(asClaim);
        if (swap) draft.find(claim => claim.id === 'revenue-yoy').value = swap.value;
        return {draft, events: ['Loaded a deliberately incorrect example draft']};
      }
      if (mode === 'reference') return {draft: facts.filter(f => f.value !== null).map(asClaim), events: ['Drafted from statement rows']};
      try {
        return {draft: await draftWithModel(source, facts), events: ['Received local model draft']};
      } catch (error) {
        return {draft: [], modelError: error.message, events: ['Local model unavailable. Draft requires source-backed corrections.']};
      }
    })
    .addNode('verify', state => ({verification: verify(state.draft, state.facts), events: ['Checked values, units and exact evidence against source']}))
    .addNode('review', ({verification}) => {
      const decision = interrupt({needsCorrection: verification.needsCorrection});
      return {decision, events: [`Reviewer action: ${decision}`]};
    })
    .addNode('finalize', ({verification, facts, decision}) => {
      const allowed = decision === 'correct' || (decision === 'approve' && !verification.needsCorrection);
      return {final: allowed ? facts.filter(f => f.value !== null) : null, events: [allowed ? 'Approved brief ready for export' : 'Brief closed without approval']};
    })
    .addEdge(START, 'extract').addEdge('extract', 'draft_brief').addEdge('draft_brief', 'verify')
    .addEdge('verify', 'review').addEdge('review', 'finalize').addEdge('finalize', END)
    .compile({checkpointer});
  const config = id => ({configurable: {thread_id: id}});
  async function read(id) {
    const snapshot = await graph.getState(config(id));
    return snapshot.values?.source ? {...snapshot.values, waiting: snapshot.next.includes('review')} : null;
  }
  return {
    read,
    async start(id, source, mode) {
      await graph.invoke({source, mode}, config(id));
      return read(id);
    },
    async decide(id, decision) {
      if (!['correct', 'approve', 'reject'].includes(decision)) throw new Error('Unknown reviewer action.');
      const state = await read(id);
      if (!state?.waiting || (decision === 'approve' && state.verification.needsCorrection)) throw new Error('This review cannot accept that action.');
      await graph.invoke(new Command({resume: decision}), config(id));
      return read(id);
    },
  };
}
