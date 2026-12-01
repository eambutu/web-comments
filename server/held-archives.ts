import { createHash } from 'node:crypto';

// The browser needs the rendered layout before it can name the stored file, because the
// file name includes a hash of the text it captures. The server keeps the serialized
// layout for a short time so the browser can ask it to store the file instead of
// uploading the same bytes again.
type Held={digest:string;body:Buffer;timer:ReturnType<typeof setTimeout>};

export class HeldArchives {
  private held=new Map<string,Held>();
  private bytes=0;
  constructor(private maxBytes=96*1024*1024,private ttl=5*60*1000) {}

  // Returns the digest that the browser computes from the same JSON, or null when
  // nothing is held and the browser should upload the layout itself.
  hold(owner:string,serialized:string) {
    this.release(owner);
    const body=Buffer.from(serialized,'utf8');
    const digest=createHash('sha256').update(body).digest('hex');
    if (this.bytes+body.length>this.maxBytes) return null;
    const timer=setTimeout(()=>this.release(owner),this.ttl);
    timer.unref?.();
    this.held.set(owner,{digest,body,timer});
    this.bytes+=body.length;
    return digest;
  }

  take(owner:string,digest:string) {
    const entry=this.held.get(owner);
    if (!entry || entry.digest!==digest) return null;
    this.release(owner);
    return entry.body;
  }

  release(owner:string) {
    const entry=this.held.get(owner);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.held.delete(owner);
    this.bytes-=entry.body.length;
  }

  get size() { return this.bytes; }
}
