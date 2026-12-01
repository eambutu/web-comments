import React from 'react';
import { SparkleIcon } from './icons';

// One entry per assistant that can reply. Adding an assistant means adding one entry.
// Each mark is a simple shape in the assistant's own color, drawn here rather than copied.
export type AgentInfo = {label:string;className:string;mark:()=>React.ReactElement};

const starburst=()=><svg className="wc-icon wc-icon-sm" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
  {Array.from({length:12},(_,i)=>{
    const angle=i*Math.PI/6+(i%2?.08:0),inner=2.2,outer=i%3===1?7:8;
    return <path key={i} d={`M${(12+Math.cos(angle)*inner).toFixed(1)} ${(12+Math.sin(angle)*inner).toFixed(1)}L${(12+Math.cos(angle)*outer).toFixed(1)} ${(12+Math.sin(angle)*outer).toFixed(1)}`}/>;
  })}
</svg>;
const knot=()=><svg className="wc-icon wc-icon-sm" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
  <circle cx="12" cy="8.5" r="4"/><circle cx="8.5" cy="14.5" r="4"/><circle cx="15.5" cy="14.5" r="4"/>
</svg>;
const fourPoint=()=><svg className="wc-icon wc-icon-sm" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
  <path d="M12 2c.6 5.4 4.6 9.4 10 10-5.4.6-9.4 4.6-10 10-.6-5.4-4.6-9.4-10-10 5.4-.6 9.4-4.6 10-10z"/>
</svg>;
const sparkle=()=><SparkleIcon size="sm"/>;

export const agents:Record<string,AgentInfo>={
  claude:{label:'Claude',className:'wc-agent-claude',mark:starburst},
  chatgpt:{label:'ChatGPT',className:'wc-agent-chatgpt',mark:knot},
  gemini:{label:'Gemini',className:'wc-agent-gemini',mark:fourPoint},
};
export const unknownAgent:AgentInfo={label:'AI',className:'wc-agent-unknown',mark:sparkle};

export function agentInfo(name?:string|null):AgentInfo {
  const key=name?.trim().toLowerCase().replace(/[^a-z]/g,'') ?? '';
  const known=Object.entries(agents).find(([id])=>key===id || key.startsWith(id));
  if (known) return known[1];
  return name?.trim() ? {...unknownAgent,label:name.trim()} : unknownAgent;
}
