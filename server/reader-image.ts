import sharp from 'sharp';
import { rasterMime } from './article-image';
import type { Failure } from './import-audit';

const maxImageWidth=1250;
const maxImageOutput=36*1024;
const imageFormats=new Set(['jpeg','png','webp','gif','heif']);

export async function articleImageData(bytes:Buffer,svg=false):Promise<string|Failure> {
  const formatFailure={code:'image-format',detail:'Reader could not identify a supported static image format.'};
  if (!svg && !rasterMime(bytes)) return formatFailure;
  try {
    const image=sharp(bytes,{limitInputPixels:16_000_000,failOn:'error'});
    const {format}=await image.metadata();
    if (svg ? format!=='svg' : !format || !imageFormats.has(format)) return formatFailure;
    // Decode and downscale once. Smaller fallback sizes resize these pixels
    // instead of decompressing the full-size source again.
    const {data,info}=await image.autoOrient().resize(maxImageWidth,maxImageWidth,{fit:'inside',withoutEnlargement:true})
      .raw().toBuffer({resolveWithObject:true});
    const pixels=()=>sharp(data,{raw:{width:info.width,height:info.height,channels:info.channels}});
    let result=await pixels().webp({quality:78}).toBuffer();
    if (result.length>maxImageOutput) {
      result=await pixels().resize(900,900,{fit:'inside',withoutEnlargement:true}).webp({quality:56}).toBuffer();
    }
    if (result.length>maxImageOutput) {
      result=await pixels().resize(650,650,{fit:'inside',withoutEnlargement:true}).webp({quality:47}).toBuffer();
    }
    return result.length<=maxImageOutput?'data:image/webp;base64,'+result.toString('base64'):
      {code:'reader-image-bytes',detail:'The smallest Reader encoding still exceeded 36 KiB.'};
  } catch (error) {
    return {code:'image-conversion',detail:error instanceof Error?error.message:'The image could not be decoded or converted.'};
  }
}
