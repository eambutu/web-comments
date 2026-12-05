import React, { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { htmlAdapter } from './comment-layer';
import { htmlDocument } from './html-document';
import { PageComments } from './page-comments';
import { sampleComments } from './sample-comments';
import {
  Avatar, CheckCircleIcon, DocumentRow, FolderPlusIcon, FolderRow, MoveIcon, ExternalIcon, GhostReply, HoverDrawer, IconButton, InlineInput, LinkIcon, Menu, MenuDivider,
  MenuItem, MoreIcon, OpenIcon, PagePlaceholder, PencilIcon, PillButton, PillGroup, PillLink, PlusIcon, RefreshIcon, SelectionBar, StatusIndicator,
  SparkleIcon, ThreadCard, ThreadList, ThreadMarker, TrashIcon, CloseIcon, ArrowUpIcon, BubbleIcon, type CardMessage, type Status,
} from './ui';
import '@fontsource-variable/inter';
import './ui/tokens.css';
import './ui/ui.css';
import './playground.css';

const title='A field guide to urban shade';
const sampleHtml=new URL('/playground',location.origin).href;
const passage='Tree canopies cool sidewalks through shade and evaporation.';

function App() {
  const [store]=useState(sampleComments);
  return <main className="playground">
    <header className="playground-header">
      <a href="/" className="playground-home">Web Comments</a>
      <h1>Playground</h1>
      <p>Try commenting on the sample page, then browse every shared component below. Sample comments clear on reload.</p>
    </header>
    <section className="playground-try" aria-labelledby="try-heading">
      <div className="playground-section-head">
        <h2 id="try-heading">Try it</h2>
        <PillButton variant="filled" icon={<SparkleIcon/>} onClick={()=>void store.previewReplies?.()}>Preview replies</PillButton>
      </div>
      <Sample store={store}/>
    </section>
    <Gallery/>
  </main>;
}

function Sample({store}:{store:ReturnType<typeof sampleComments>}) {
  const root=useRef<HTMLElement|null>(null);
  const example=useRef<HTMLSpanElement>(null);
  const [element,setElement]=useState<HTMLElement|null>(null);
  const adapter=useCallback(()=>{
    const page=htmlDocument(element!,()=>({url:sampleHtml,title}));
    const base=htmlAdapter({root:element!,capture:range=>page.capture(range),highlightName:'web-comments-playground'});
    return {...base,dispose(){base.dispose();page.dispose();}};
  },[element]);
  function selectPassage() {
    if (!example.current) return;
    example.current.scrollIntoView({block:'nearest'});
    const range=document.createRange();
    range.selectNodeContents(example.current);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  }
  return <>
    <div className="playground-selection"><PillButton onClick={selectPassage}>Select a sample passage</PillButton>
      <span>Then choose Comment, or press C.</span></div>
    <article ref={node=>{root.current=node;if (node && node!==element) setElement(node);}} className="playground-article">
      <header>
        <h3>{title}</h3>
        <p>A short guide to cooler streets in summer.</p>
      </header>
      <section>
        <h4>How trees cool a street</h4>
        <p><span ref={example}>{passage}</span> Leaves intercept sunlight and release water vapor. As that water evaporates, it absorbs heat from the surroundings.</p>
      </section>
      <section>
        <h4>What to check on a walk</h4>
        <p>Follow the same route at midday and in the late afternoon. Compare the places where people wait, such as bus stops and crossings, with stretches where they keep moving.</p>
      </section>
    </article>
    {element && <PageComments adapter={adapter} store={store} source={sampleHtml}/>}
  </>;
}

// Every shared component in every state. The gallery screenshot test compares this section.
function Gallery() {
  return <section id="gallery" className="gallery" aria-labelledby="gallery-heading">
    <h2 id="gallery-heading">Components</h2>
    <p className="gallery-note">Built from <code>src/ui</code> and the tokens in <code>src/ui/tokens.css</code>. Add new components here.</p>
    <Specimen name="Tokens" id="gallery-tokens"><Swatches/></Specimen>
    <Specimen name="StatusIndicator and DocumentRow" id="gallery-status"><StatusRows/></Specimen>
    <Specimen name="Avatar" id="gallery-avatars">
      <div className="gallery-row">
        {([['Person','P',undefined],['Claude','','Claude'],['ChatGPT','','ChatGPT'],['Gemini','','Gemini'],['Unknown agent','','Perplexity']] as const)
          .map(([label,name,agent])=><figure key={label}><Avatar name={name} agent={agent}/><figcaption>{label}</figcaption></figure>)}
        <figure><Avatar ghost/><figcaption>Ghost</figcaption></figure>
      </div>
    </Specimen>
    <Specimen name="PillButton, IconButton" id="gallery-buttons">
      <div className="gallery-row">
        <PillButton icon={<CheckCircleIcon/>}>Resolve</PillButton>
        <PillButton icon={<CheckCircleIcon/>} disabled>Resolve</PillButton>
        <PillGroup label="Page actions"><PillLink href="https://example.org" icon={<ExternalIcon size="sm"/>}>Live page</PillLink><PillButton variant="filled">Share</PillButton></PillGroup>
        <PillButton className="wc-threads-pill" icon={<BubbleIcon/>}>2 threads</PillButton>
        <IconButton label="More actions"><MoreIcon size="lg"/></IconButton>
        <IconButton label="Close" variant="quiet" size="sm"><CloseIcon size="sm"/></IconButton>
        <IconButton label="Post comment" variant="ink"><ArrowUpIcon size="sm"/></IconButton>
      </div>
    </Specimen>
    <Specimen name="SelectionBar, ThreadMarker" id="gallery-page">
      <div className="gallery-row gallery-page-controls">
        <SelectionBar onComment={()=>{}} style={{position:'relative'}}/>
        <ThreadMarker count={2} label="Open comment 1" onOpen={()=>{}} style={{position:'relative'}}/>
      </div>
    </Specimen>
    <Specimen name="InlineInput" id="gallery-inputs"><Inputs/></Specimen>
    <Specimen name="Menu, MenuItem" id="gallery-menu"><DocumentMenu/></Specimen>
    <Specimen name="ThreadCard" id="gallery-cards"><Cards/></Specimen>
    <Specimen name="ThreadList" id="gallery-thread-list"><div className="gallery-thread-list"><ThreadList onOpen={()=>{}} items={[
      {id:'a',quote:'Tree canopies cool sidewalks through shade and evaporation.',name:'You',
        body:'How much cooler is a shaded sidewalk at midday, compared with one in full sun?',replies:2,time:'4m',unreadAgent:'Claude'},
      {id:'b',quote:'Leaves intercept sunlight and release water vapor.',name:'You',body:'Does this depend on the species?',replies:1,time:'1h'},
      {id:'c',quote:'Compare the places where people wait, such as bus stops and crossings, with stretches where they keep moving.',
        name:'You',body:'Try the crossing on Elm Street.',replies:0,time:'Nov 28'},
    ]}/></div></Specimen>
    <Specimen name="HoverDrawer" id="gallery-drawer"><Drawer/></Specimen>
    <Specimen name="PagePlaceholder" id="gallery-placeholder">
      <div className="gallery-placeholders">
        <PagePlaceholder state="importing" title="publication.example" host="publication.example"/>
        <PagePlaceholder state="failed" title="publication.example" host="publication.example" message="The page took too long to respond."
          action={<PillButton variant="filled" icon={<RefreshIcon/>}>Try again</PillButton>}/>
        <PagePlaceholder state="opening" title="A field guide to urban shade" host="example.org"/>
      </div>
    </Specimen>
  </section>;
}

function Specimen({name,id,children}:{name:string;id:string;children:ReactNode}) {
  return <section className="gallery-specimen" id={id} aria-label={name}><h3>{name}</h3>{children}</section>;
}

const swatchGroups:[string,string[]][]=[
  ['Text',['--wc-text','--wc-text-body','--wc-text-secondary','--wc-text-muted']],
  ['Surfaces',['--wc-surface','--wc-hover','--wc-current','--wc-border']],
  ['Accent and ink',['--wc-accent','--wc-ink']],
  ['Status',['--wc-status-incomplete','--wc-status-saving','--wc-status-reply']],
  ['Agents',['--wc-agent-claude','--wc-agent-chatgpt','--wc-agent-gemini']],
  ['Highlights',['--wc-highlight','--wc-highlight-line','--wc-highlight-draft']],
];
function Swatches() {
  return <div className="gallery-swatches">{swatchGroups.map(([group,names])=><div key={group}>
    <h4>{group}</h4>
    {names.map(name=><div className="gallery-swatch" key={name}><span style={{background:`var(${name})`}}/><code>{name}</code></div>)}
  </div>)}</div>;
}

const statuses:[Status,string,'html'|'pdf',string][]=[
  ['incomplete','Reward Hacking in Reinforcement Learning','html','lilianweng.github.io'],
  ['saving','Saving example.org/article…','html','example.org'],
  ['reply','A field guide to urban shade','html','web-comments.onrender.com'],
  ['responding','A field guide to urban shade','html','web-comments.onrender.com'],
  ['none','Attention Is All You Need','pdf','arxiv.org'],
];
function StatusRows() {
  return <div className="gallery-status">{statuses.map(([state,name,kind,host])=><div className="gallery-status-row" key={state}>
    <div className="gallery-doc"><DocumentRow title={name} kind={kind} host={host} status={state} onOpen={()=>{}} onMenu={()=>{}}/></div>
    <span className="gallery-status-dot"><StatusIndicator state={state}/></span>
    <code>{state}</code>
  </div>)}
  <div className="gallery-status-row">
    <div className="gallery-doc"><DocumentRow title="Current document" kind="html" host="example.org" status="none" current onOpen={()=>{}} onMenu={()=>{}}/></div>
    <span/><code>current</code>
  </div>
  <div className="gallery-status-row">
    <div className="gallery-doc"><DocumentRow title="Menu open" kind="html" host="example.org" status="none" menuOpen onOpen={()=>{}} onMenu={()=>{}}/></div>
    <span/><code>menu open</code>
  </div>
  <div className="gallery-status-row">
    <div className="gallery-doc"><FolderRow name="Reading list" open onToggle={()=>{}} onMenu={()=>{}}/></div>
    <span/><code>folder open</code>
  </div>
  <div className="gallery-status-row">
    <div className="gallery-doc"><FolderRow name="Papers" open={false} status="reply" onToggle={()=>{}} onMenu={()=>{}}/></div>
    <span/><code>folder closed, reply inside</code>
  </div>
  <div className="gallery-status-row">
    <div className="gallery-doc"><FolderRow name="Drop here" open={false} dropTarget onToggle={()=>{}} onMenu={()=>{}}/></div>
    <span/><code>folder drop target</code>
  </div>
  </div>;
}

function Inputs() {
  const [comment,setComment]=useState('Is the difference bigger at midday or later?');
  const [reply,setReply]=useState('');
  const [link,setLink]=useState('https://example.org/article');
  return <div className="gallery-stack">
    <InlineInput label="Comment" value={comment} onChange={setComment} onSubmit={()=>{}} send emphasis/>
    <InlineInput label="Reply" placeholder="Reply…" value={reply} onChange={setReply} onSubmit={()=>{}}/>
    <InlineInput label="Link to import" value={link} onChange={setLink} onSubmit={()=>{}} emphasis type="url">
      <button type="submit" className="wc-input-submit">Import</button>
      <IconButton label="Cancel import" size="sm"><CloseIcon/></IconButton>
    </InlineInput>
  </div>;
}

function DocumentMenu() {
  return <Menu label="Actions for A field guide to urban shade" className="gallery-menu" header={<>
    <p className="wc-menu-title">A field guide to urban shade</p>
    <p>web-comments.onrender.com · Saved Nov 30</p>
    <p>2 open threads · 1 needs sending to AI</p>
  </>}>
    <MenuItem icon={<OpenIcon/>}>Open live page</MenuItem>
    <MenuItem icon={<LinkIcon/>}>Copy share link</MenuItem>
    <MenuItem icon={<PencilIcon/>}>Rename</MenuItem>
    <MenuItem icon={<MoveIcon/>}>Move to…</MenuItem>
    <MenuItem icon={<RefreshIcon/>} detail="Re-captures the page and keeps your threads">Save a fresh copy</MenuItem>
    <MenuDivider/>
    <MenuItem icon={<TrashIcon/>} danger>Remove from library</MenuItem>
  </Menu>;
}

const you=(id:string,body:string,time='2m'):CardMessage=>({id,role:'user',name:'You',time,body:<p>{body}</p>});
const ai=(id:string,agent:string|null,body:string,chatUrl?:string):CardMessage=>({id,role:'assistant',name:'AI',agent,chatUrl,time:'1m',body:<p>{body}</p>});
const answer='In “How trees cool a street,” shade blocks direct sunlight and evaporation uses heat from the surrounding air.';
function Cards() {
  const [requested,setRequested]=useState(true);
  const [draft,setDraft]=useState('Is the difference bigger at midday or later?');
  const thread=(messages:CardMessage[],ai:boolean|null,onToggle=()=>{})=><ThreadCard mode="thread" messages={messages}
    aiRequested={ai} onToggleAi={onToggle} onResolve={()=>{}} reply="" onReply={()=>{}} onSend={()=>{}}/>;
  const states:[string,ReactNode][]=[
    ['New comment',<ThreadCard mode="new" draft={draft} onDraft={setDraft} onPost={()=>{}} onCancel={()=>{}}/>],
    ['Ghost reply (click × to skip)',thread([you('a','Is the difference bigger at midday or later?','now')],requested,()=>setRequested(value=>!value))],
    ['AI reply skipped',thread([you('b','Just a note for myself.','now')],false)],
    ['Claude replied, with Open chat',thread([you('c','How much does this cool the sidewalk?'),ai('d','Claude',answer,'https://claude.ai/')],null)],
    ['ChatGPT replied, no chat link',thread([you('e','How much does this cool the sidewalk?'),ai('f','ChatGPT',answer)],null)],
    ['Gemini replied, then a follow-up',thread([you('g','How much does this cool the sidewalk?'),ai('h','Gemini',answer),you('i','And at night?','now')],true)],
    ['Unknown assistant',thread([you('j','Summarize this section.'),ai('k','Perplexity',answer)],null)],
    ['Legacy AI reply',thread([you('l','@AI what is this?'),ai('m',null,answer)],null)],
    ['With a notice',<ThreadCard mode="thread" notice="The original passage could not be located." messages={[you('n','Where did this go?')]}
      aiRequested={true} onToggleAi={()=>{}} onResolve={()=>{}} reply="" onReply={()=>{}} onSend={()=>{}}/>],
  ];
  return <div className="gallery-cards">{states.map(([label,card])=><figure key={label}>{card}<figcaption>{label}</figcaption></figure>)}</div>;
}

function Drawer() {
  const [menu,setMenu]=useState(-1);
  const [open,setOpen]=useState(new Set(['trees']));
  const toggle=(id:string)=>setOpen(known=>{const next=new Set(known);if (!next.delete(id)) next.add(id);return next;});
  const docs=useMemo(()=>statuses.slice(0,5).map(([state,name,kind,host],index)=>({state,name:index===4?'Notes on street trees':name,kind,host})),[]);
  return <div className="gallery-drawer-frame">
    <HoverDrawer label="My pages" open keepOpen footer={<div className="wc-drawer-actions">
      <button type="button" className="wc-drawer-import"><PlusIcon/>Import a link</button>
      <button type="button" className="wc-drawer-import wc-drawer-folder" aria-label="New folder"><FolderPlusIcon/></button>
    </div>}>
      <FolderRow name="Reinforcement learning" open={open.has('rl')} status="incomplete" onToggle={()=>toggle('rl')} onMenu={()=>{}}/>
      {open.has('rl') && <DocumentRow title={docs[0].name} kind={docs[0].kind} host={docs[0].host} status={docs[0].state} depth={1}
        onOpen={()=>{}} onMenu={()=>{}}/>}
      <FolderRow name="Street trees" open={open.has('trees')} status="reply" onToggle={()=>toggle('trees')} onMenu={()=>{}}/>
      {open.has('trees') && docs.slice(2,5).map((doc,index)=><DocumentRow key={index} title={doc.name} kind={doc.kind} host={doc.host}
        status={doc.state} depth={1} current={index===0} menuOpen={menu===index} onOpen={()=>{}} onMenu={()=>setMenu(menu===index?-1:index)}/>)}
      <DocumentRow title={docs[1].name} kind={docs[1].kind} host={docs[1].host} status={docs[1].state} onOpen={()=>{}} onMenu={()=>{}}/>
      <DocumentRow title="Attention Is All You Need" kind="pdf" host="arxiv.org" status="none" onOpen={()=>{}} onMenu={()=>{}}/>
    </HoverDrawer>
    <div className="gallery-drawer-tab">
      <div><HoverDrawer label="My pages" open={false}>{null}</HoverDrawer></div>
      <div><HoverDrawer label="My pages" status="reply" open={false}>{null}</HoverDrawer></div>
    </div>
  </div>;
}

createRoot(document.getElementById('app')!).render(<App/>);
