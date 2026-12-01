import type { Capture, Thread } from './model';

// Messages between the page layer (markers, selection bar, highlights) and the thread card.
// In the extension they cross a port to the card's extension-origin frame.
export type PageToCard =
  | {type:'page';source:string}
  | {type:'closed'}
  | {type:'draft';capture:Capture}
  | {type:'thread';id:string}
  | {type:'missing';ids:string[]}
  | {type:'resolve'};

export type CardToPage =
  | {type:'threads';threads:Thread[];counts:Record<string,number>}
  | {type:'focus';id:string}
  | {type:'dismiss'}
  | {type:'dirty';value:boolean}
  | {type:'height';pixels:number};
