import React from 'react';

// Stroke icons drawn on a 24-unit grid. They take the current text color.
type IconProps = {size?:'sm'|'md'|'lg';className?:string};
function Svg({size='md',className,fill=false,children}:IconProps & {fill?:boolean;children:React.ReactNode}) {
  return <svg className={'wc-icon wc-icon-'+size+(className?' '+className:'')} viewBox="0 0 24 24" aria-hidden="true"
    fill={fill?'currentColor':'none'} stroke={fill?'none':'currentColor'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>;
}
export const SparkleIcon=(props:IconProps)=><Svg {...props} fill><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z"/></Svg>;
export const CheckCircleIcon=(props:IconProps)=><Svg {...props}><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8"/></Svg>;
export const BubbleIcon=(props:IconProps)=><Svg {...props}><path d="M4 5h16v11H9l-5 4z"/></Svg>;
export const ArrowUpIcon=(props:IconProps)=><Svg {...props}><path d="M12 19V5M5 12l7-7 7 7"/></Svg>;
export const CloseIcon=(props:IconProps)=><Svg {...props}><path d="M6 6l12 12M18 6 6 18"/></Svg>;
export const ExternalIcon=(props:IconProps)=><Svg {...props}><path d="M7 17 17 7M8 7h9v9"/></Svg>;
export const OpenIcon=(props:IconProps)=><Svg {...props}><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></Svg>;
export const LinkIcon=(props:IconProps)=><Svg {...props}><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></Svg>;
export const PencilIcon=(props:IconProps)=><Svg {...props}><path d="M4 20h4L19 9l-4-4L4 16z"/></Svg>;
export const RefreshIcon=(props:IconProps)=><Svg {...props}><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></Svg>;
export const TrashIcon=(props:IconProps)=><Svg {...props}><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></Svg>;
export const SidebarIcon=(props:IconProps)=><Svg {...props}><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M9.5 5v14"/></Svg>;
// A shape-and-stroke mark for canvases.
export const CanvasIcon=(props:IconProps)=><Svg {...props}><rect x="3.5" y="3.5" width="8" height="8" rx="1.5"/><circle cx="16.5" cy="16.5" r="4"/><path d="M14 6.5c2-2 4.5-1.5 5.5.5M5 19c2-3 4-3 6-1"/></Svg>;
export const TextIcon=(props:IconProps)=><Svg {...props}><path d="M6 3.5h8l4 4v13H6z"/><path d="M9 11h6M9 14.5h6M9 18h4"/></Svg>;
export const PlusIcon=(props:IconProps)=><Svg {...props}><path d="M12 5v14M5 12h14"/></Svg>;
export const MoreIcon=(props:IconProps)=><Svg {...props} fill><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></Svg>;
export const FolderIcon=(props:IconProps)=><Svg {...props}><path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2.2h7.2a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></Svg>;
export const FolderPlusIcon=(props:IconProps)=><Svg {...props}><path d="M20.5 12V9.7a2 2 0 0 0-2-2h-7.2l-2-2.2H5.5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2H12"/><path d="M18 15v6M15 18h6"/></Svg>;
export const MoveIcon=(props:IconProps)=><Svg {...props}><path d="M20.5 11V9.7a2 2 0 0 0-2-2h-7.2l-2-2.2H5.5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2H11"/><path d="M14.5 17.5h6.5M18 14.5l3 3-3 3"/></Svg>;
export const ChevronIcon=(props:IconProps)=><Svg {...props}><path d="M9.5 6.5 15 12l-5.5 5.5"/></Svg>;
export const CheckIcon=(props:IconProps)=><Svg {...props}><path d="M5 12.5l4.5 4.5L19 7.5"/></Svg>;
