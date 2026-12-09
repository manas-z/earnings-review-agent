import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './style.css';

async function api(path, body, method = body == null ? 'GET' : 'POST') {
  const response = await fetch(path, body instanceof File ? {method,headers:{'content-type':'application/octet-stream'},body}
    : {method,...(body == null ? {} : {headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
  const data = await response.json();
  if(!response.ok) throw new Error(data.error ?? 'The request failed.');
  return data;
}

const fmt = (value,unit) => value == null ? '—' : unit === '% YoY' ? value+'%' : financeMoney(value);
function financeMoney(value,scale=1,digits) {
  if(!Number.isFinite(value)) return '—';
  return (value<0?'−':'')+'$'+(Math.abs(value)/scale).toLocaleString('en-US',
    digits==null?{maximumFractionDigits:3}:{minimumFractionDigits:digits,maximumFractionDigits:digits})+(scale===1000?'B':'M');
}
const statuses = {verified:'Verified',mismatch:'Mismatch',missing:'Missing',unavailable:'Unavailable'};
const defaultExchange = ticker => ['AAPL','MSFT','NVDA','ANT'].includes(ticker) ? 'NASDAQ' : '';

function Market({source}) {
  const ticker = source.period.ticker ?? 'MSFT';
  const [exchange,setExchange] = useState(source.period.exchange ?? defaultExchange(ticker));
  const symbol = exchange+':'+ticker;
  const valid = /^(NASDAQ|NYSE|AMEX):[A-Z][A-Z0-9.]{0,7}$/.test(symbol);
  const chart = valid ? 'https://www.tradingview.com/symbols/'+symbol.replace(':','-')+'/'
    : 'https://www.tradingview.com/chart/?symbol='+encodeURIComponent(ticker);
  const widget = 'https://www.tradingview-widget.com/embed-widget/symbol-overview/?locale=en#'+encodeURIComponent(JSON.stringify({
    symbols:[[symbol,symbol+'|1M']],chartOnly:false,width:'100%',height:'100%',locale:'en',colorTheme:'light',
    showVolume:false,hideDateRanges:false,hideMarketStatus:false,scalePosition:'right',scaleMode:'Normal',
  }));
  const {revenueGrowth,margin,marginChange,net} = source.research;
  const growth = revenueGrowth == null ? 'Comparable prior-year revenue is unavailable.'
    : 'Revenue '+(revenueGrowth<0?'fell ':'grew ')+Math.abs(revenueGrowth).toFixed(1)+'% versus the same quarter a year ago.';
  const margins = margin == null ? 'Operating margin is unavailable for this statement.'
    : 'Operating margin was '+margin.toFixed(1)+'%'+(marginChange==null||Math.abs(marginChange)<.05?'.':
      ', '+(marginChange<0?'down ':'up ')+Math.abs(marginChange).toFixed(1)+' percentage points year over year.');
  return <div className="market-layout" id="market">
    <section className="panel"><div className="panel-head"><div><h3 id="chart-title">{ticker} share price</h3>
      <p>Market data can be delayed. Check the latest timestamp on the chart.</p></div>
      <a className="chart-link" href={chart} target="_blank" rel="noopener noreferrer">Open chart ↗</a></div>
      <div id="chart-host">{valid ? <iframe title={ticker+' share-price chart'} src={widget} referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"/> :
        <label className="chart-exchange">Choose the listing exchange <select value={exchange} onChange={event=>setExchange(event.target.value)}>
          <option value="">Select exchange</option>{['NASDAQ','NYSE','AMEX'].map(value=><option key={value}>{value}</option>)}
        </select></label>}</div></section>
    <section className="panel"><div className="panel-head"><div><h3>What changed this quarter</h3><p>Reported results and questions to check next.</p></div></div>
      <div className="market-notes"><ul><li>{growth}</li><li>{margins}</li>{net && <li>
      {net.current<0?'Reported net loss was ':'Reported net income was '}{financeMoney(Math.abs(net.current),1000,2)}.</li>}
      {source.items?.map(item=><li key={item.title}>{item.title} was {financeMoney(item.amount,1000,2)}. <a href={item.sourceUrl}
          target="_blank" rel="noopener noreferrer">See prospectus</a></li>)}</ul>
      <h4>Before making a decision</h4><p>Check whether growth is turning into cash, what drove any large gains or losses, and how much future growth the current price assumes. Use the chart to see how shares traded around the report.</p></div></section>
  </div>;
}

function Review({state,busy,onDecision}) {
  const {source,verification,waiting,final,id} = state;
  const {checks,needsCorrection,unexpected} = verification;
  const [selected,setSelected] = useState(()=>checks.find(item=>item.status==='mismatch')?.id ?? checks[0].id);
  const fact = checks.find(item=>item.id===selected) ?? checks[0];
  const apple = source.period.ticker==='AAPL';
  const sourceName = source.period.sourceName ?? (apple?'Apple consolidated financial statements':'Microsoft Investor Relations');
  const sourceAction = apple?'Open statement PDF':sourceName.startsWith('SEC')?'Open SEC filing':sourceName.includes('prospectus')?'Open IPO prospectus':'Open original release';
  const status = waiting ? (needsCorrection?'Needs review':'Ready for approval') : final?'Approved':'Rejected';
  return <div className="review" id="review">
    <div className="review-top"><div><h2>{source.period.company ?? 'Microsoft'} · {source.period.label}</h2>
      <p>Quarter ended {source.end} · {source.origin==='live'?'Live release':'Saved release'}</p></div>
      <span className={'badge '+(waiting&&needsCorrection?'warn':final?'verified':'')}>{status}</span></div>
    <div className="metrics">{checks.filter(item=>item.id.endsWith('-usd')).map(item=>{
      const change=checks.find(other=>other.id===item.id.replace('-usd','-yoy'));
      return <div className="metric" key={item.id}><span>{item.label}</span><strong>{financeMoney(item.value,1000,2)}</strong>
        <small>{change?.value==null?'YoY growth unavailable':fmt(change.value,'% YoY')+' year over year'}</small></div>;
    })}</div>
    <Market key={source.period.ticker} source={source}/>
    <div className="review-layout">
      <section className="panel"><div className="panel-head"><div><h3>Claim verification</h3><p>Draft figures compared with the release.</p></div>
        <span className="mini-tag">{checks.filter(item=>item.status==='verified').length} / {checks.length} draft claims verified</span></div>
        <div id="checks">{checks.map(item=><button type="button" className="check" key={item.id} aria-pressed={fact.id===item.id}
          onClick={()=>setSelected(item.id)}>
          <span className="check-name">{item.label}{item.status==='mismatch'&&<small>Draft {fmt(item.claim?.value,item.unit)}</small>}</span>
          <span className="check-value">{fmt(item.value,item.unit)}</span><span className={'badge '+item.status}>{statuses[item.status]}</span>
        </button>)}{!!unexpected.length&&<p className="extra">Unsupported claims omitted: {unexpected.join(', ')}</p>}</div></section>
      <div className="right">
        <section className="panel" id="evidence"><div className="panel-head"><div><h3>Source evidence</h3><p>{fact.label}</p></div></div>
          <div className="evidence-body" id="evidence-body"><div className="source-name">{sourceName}</div><div className="source-date">{source.tableHeader}</div>
            <blockquote>{fact.quote}</blockquote>{fact.calculation && <p className="calculation">{fact.calculation}</p>}
            <a href={fact.sourceUrl} target="_blank" rel="noopener noreferrer">{sourceAction} ↗</a></div></section>
        <section className="panel" id="activity"><div className="panel-head"><h3>Review history</h3></div>
          <ol id="events">{state.events.map((event,index)=><li key={index}>{event}</li>)}</ol></section>
      </div>
    </div>
    <section className="actions" aria-label="Reviewer decision">{waiting ? <>
      <div><strong>Reviewer decision</strong><p>{needsCorrection?'Compare highlighted claims with their sources.':'Confirm the sourced figures to unlock export.'}</p></div>
      <div className="action-buttons"><button className="secondary" disabled={busy} onClick={()=>onDecision('reject')}>Reject</button>
        <button className="primary" disabled={busy} onClick={()=>onDecision(needsCorrection?'correct':'approve')}>
          {needsCorrection?'Apply corrections and approve':'Approve brief'}</button></div></> : final ? <>
      <div><strong>Approved brief</strong><p>The export includes the figures, calculations and source links.</p></div>
      <a className="primary" href={'/api/reviews/'+id+'/export'}>Download Markdown ↓</a></> :
      <div><strong>Review rejected</strong><p>Choose a quarter to start another review.</p></div>}</section>
  </div>;
}

function App() {
  const [catalog,setCatalog] = useState([]);
  const [watchlist,setWatchlist] = useState([]);
  const [review,setReview] = useState(null);
  const [notice,setNotice] = useState(null);
  const [busy,setBusy] = useState(false);
  const [watchedBusy,setWatchedBusy] = useState(false);
  const [ticker,setTicker] = useState('');
  const [company,setCompany] = useState('MSFT');
  const [period,setPeriod] = useState('2026-Q2');
  const [edition,setEdition] = useState('archive');
  const [mode,setMode] = useState('reference');
  const companyList = new Map(catalog.map(item=>[item.ticker,item.company]));
  if(review?.source.period.ticker && !companyList.has(review.source.period.ticker)){
    companyList.set(review.source.period.ticker,review.source.period.company);
  }
  const choices = catalog.filter(item=>item.ticker===company);
  const currentPeriod = choices.some(item=>item.id===period)?period:choices[0]?.id??'';
  const refresh = async () => {
    const [periods,list] = await Promise.all([api('/api/periods'),api('/api/watchlist')]);
    setCatalog(periods);setWatchlist(list);
    return periods;
  };
  function showReview(state) {
    setReview(state);
    setCompany(state.source.period.ticker ?? 'MSFT');
    setPeriod(state.source.period.id);
    history.replaceState(null,'','/?review='+encodeURIComponent(state.id));
  }
  useEffect(()=>{
    const id = new URLSearchParams(location.search).get('review');
    refresh().then(async()=>{if(id)showReview(await api('/api/reviews/'+encodeURIComponent(id)));})
      .catch(error=>setNotice({text:error.message,kind:'error'}));
  },[]);
  async function run(operation, message='Updating review…') {
    setBusy(true);setNotice({text:message,kind:'loading'});
    try {
      const state=await operation();showReview(state);
      setNotice(state.modelError?{kind:'error',text:'The local model did not return a usable draft. You can still approve the source-backed figures.'}:
        state.mode==='example'&&state.waiting?{kind:'info',text:'Example draft · Reported revenue growth was deliberately entered as 15% to demonstrate verification.'}:null);
    } catch(error){setNotice({text:error.message,kind:'error'});}
    finally{setBusy(false);}
  }
  const start=(period,source,mode)=>run(()=>api('/api/reviews',{period,source,mode}),
    mode==='ollama'?'Reading the release and drafting with Ollama…':'Checking the quarterly statement…');
  async function watch(operation,onSuccess) {
    setWatchedBusy(true);setNotice({text:'Updating your watchlist…',kind:'loading'});
    try {
      const result=await operation();
      const updated=await refresh();
      if(result.ticker && updated.some(item=>item.ticker===result.ticker)) {
        setCompany(result.ticker);setPeriod(updated.find(item=>item.ticker===result.ticker).id);
      }
      if(!result.ticker && !updated.some(item=>item.ticker===company)){setCompany('MSFT');setPeriod('2026-Q2');}
      setNotice({text:result.error ?? onSuccess(result),kind:result.error?'error':'info'});
    }catch(error){setNotice({text:error.message,kind:'error'});}
    finally{setWatchedBusy(false);}
  }
  const selectedTicker=review?.source.period.ticker ?? company;
  return <div className="shell"><aside className="sidebar">
    <a href="/" className="brand"><span className="logo" aria-hidden="true">≋</span><span>Earnings Desk</span></a><p className="nav-title">WORKSPACE</p>
    <a href="#workspace" className="nav-link" aria-current="page">▤ Review desk</a>
    {[['watchlist','☆ Watchlist'],['market','↗ Price & earnings'],['evidence','↗ Source evidence'],['activity','◷ Review history']].map(([id,label])=>
      <a className="nav-link" href={'#'+id} key={id}>{label}</a>)}<div className="desk-note"><span className="signal"/> Local workspace</div>
    </aside><main id="workspace"><header className="topbar"><span>Workspace <span className="slash">/</span> Review desk</span>
      <span className="ticker"><strong>{selectedTicker}</strong> <span>{review?.source.period.exchange??defaultExchange(selectedTicker)}</span></span></header>
    <div className="page"><div className="heading"><div><h1>Earnings review</h1><p>Check quarterly figures against the original statement and approve a sourced brief.</p></div>
      <button className="secondary" disabled={busy} onClick={()=>start('2026-Q2','archive','example')}>Load review example ↗</button></div>
    <section className="watchlist panel" id="watchlist"><div className="watchlist-head"><div><h2>Company watchlist</h2><p>Track reported quarters for the U.S. stocks you follow.</p></div>
      <form className="watch-form" onSubmit={event=>{event.preventDefault();watch(()=>api('/api/watchlist',{ticker}),item=>{setTicker('');return item.ticker+' added to your watchlist.';});}}>
        <label htmlFor="watch-ticker">Stock ticker</label><input id="watch-ticker" value={ticker} onChange={event=>setTicker(event.target.value)} placeholder="e.g. NVDA" maxLength={8} required/>
        <button className="secondary" disabled={watchedBusy} type="submit">Add company</button></form></div>
      {watchlist.map(item=><article className="watch-row" key={item.ticker}><div><strong>{item.ticker}</strong> <span>{item.company??'Waiting for source'}</span>
        <p>{item.latest?'Latest available quarter · '+item.latest:'No quarterly data saved'}{item.error&&' · '+item.error}</p></div>
        <div className="watch-actions">{item.periods.length>0&&<button className="secondary" disabled={busy} onClick={()=>start(item.periods[0].id,'archive','reference')}>Review latest</button>}
          <button className="secondary" disabled={watchedBusy} onClick={()=>watch(()=>api('/api/watchlist/'+item.ticker+'/refresh',{}),()=> 'Checked '+item.ticker+' for newer earnings.')}>Refresh</button>
          <label className="secondary import-label">Import SEC JSON<input type="file" className="visually-hidden" aria-label={'Import SEC JSON for '+item.ticker} accept=".json,application/json"
            disabled={watchedBusy} onChange={event=>{const file=event.target.files[0];event.target.value='';if(file)watch(()=>api('/api/watchlist/'+item.ticker+'/import',file),()=> 'SEC quarterly data imported for '+item.ticker+'.');}}/></label>
          <button className="secondary" aria-label={'Remove '+item.ticker} disabled={watchedBusy} onClick={()=>watch(()=>api('/api/watchlist/'+item.ticker,null,'DELETE'),()=>item.ticker+' removed from your watchlist.')}>Remove</button>
        </div></article>)}</section>
    <form className="toolbar" onSubmit={event=>{event.preventDefault();start(currentPeriod,edition,mode);}}>
      <label><span id="company-label">Company</span><select aria-labelledby="company-label" value={company} onChange={e=>{setCompany(e.target.value);setPeriod('');}} disabled={busy}>{[...companyList].map(([key,name])=><option value={key} key={key}>{name}</option>)}</select></label>
      <label>Fiscal quarter<select required value={currentPeriod} onChange={e=>setPeriod(e.target.value)} disabled={busy}>{choices.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label>Source<select value={edition} disabled={busy} onChange={e=>setEdition(e.target.value)}><option value="archive">Saved release</option><option value="live">Fetch latest data</option></select></label>
      <label>Draft method<select value={mode} disabled={busy} onChange={e=>setMode(e.target.value)}><option value="reference">Statement extraction</option><option value="ollama">Local AI · Ollama</option></select></label>
      <button type="submit" className="primary" disabled={busy||!currentPeriod}>Run review →</button>
    </form>
    {notice&&<div id="notice" role="status" className={notice.kind}>{notice.text}</div>}
    {review?<Review key={review.id} state={review} busy={busy} onDecision={decision=>run(()=>api('/api/reviews/'+review.id+'/decision',{decision}))}/>
      :<div className="empty"><span className="empty-icon" aria-hidden="true">▤</span><h2>Review a quarterly release</h2><p>Choose a quarter, or load an example that shows how the app catches a reporting error.</p></div>}
    </div></main></div>;
}

createRoot(document.getElementById('root')).render(<App/>);
