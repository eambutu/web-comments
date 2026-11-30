// A reduced Transformer Circuits article. Its look comes from scripts: the Distill
// template (layout CSS, math, citations, footnotes) and the site's figure loader.
export const distillUrl=new URL('https://circuits.example/2025/graphs/methods.html');

export const distillSource=`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Circuit Fixture</title>
<script src="/serve/distill.template.v2-relative.js"></script>
<d-front-matter><script type="text/json">{"title":"Circuit Fixture","authors":[]}</script></d-front-matter>
<link rel="stylesheet" href="static_js/style.css">
<script src="static_js/init.js"></script>
<d-bibliography src="bibliography.bib"></d-bibliography>
<modal><div class="modal-hide">×</div></modal>
</head><body>
<d-title><h1>Circuit Fixture</h1></d-title><style>d-title:first-of-type {display: none;}</style>
<d-title class="real-title"><h1>Circuit Fixture</h1><div class="sn-figma-div" data-args='{"figma_slug":"overview-svg"}'></div></d-title>
<d-article>
<d-contents><nav class="l-text toc"><div><a href="#intro">Introduction</a></div><div><a href="#method">Method</a></div></nav></d-contents>
<h2><a id="intro" href="#intro">Introduction</a></h2>
<p>Features compose circuits <d-cite key="olah2020zoom,elhage2022toy"></d-cite>, as argued before <d-cite key="elhage2022toy"></d-cite>.
A footnote follows.<d-footnote>Footnote text citing <d-cite key="olah2020zoom"></d-cite>.</d-footnote> See <a href="#method">§ Method</a>.</p>
<p>The loss is <d-math>L = \\sum_i x_i</d-math> and in display form:</p>
<d-math block>\\mathcal{L}_{MSE} = \\|\\hat{y} - y\\|^2</d-math>
<div class="sn-figma-div" data-args="{'figma_slug':'metrics-svg'}"></div>
<h2><a id="method" href="#method">Method</a></h2>
<h3><a id="method-detail" href="#method-detail">Detail</a></h3>
<p>Explore the graph below.</p>
<div class="cg-div" data-args='{"slug":"demo"}'></div>
</d-article>
<d-appendix><h3><a id="ack" href="#ack">Acknowledgments</a></h3><p>Thanks.</p></d-appendix>
<script>init()</script>
</body></html>`;

// The parts of the template the importer reads: its CSS strings, one with a // comment.
export const distillTemplate=`(function(){
  var base = ${JSON.stringify('html { font-size: 14px; } body { margin: 0; }\n')};
  var layout = ${JSON.stringify('.base-grid, d-title, d-article, d-appendix { display: grid; grid-template-columns: [screen-start] 8px [page-start text-start] 1fr [text-end page-end] 8px [screen-end]; }\n')};
  var title = ${JSON.stringify('d-title h1 { grid-column: text; font-size: 50px; }\n')};
  var byline = ${JSON.stringify('d-byline { display: block; }\n')};
  var article = ${JSON.stringify('d-article { contain: layout style; border-top: 1px solid rgba(0, 0, 0, 0.1); }\nd-article > *, d-appendix > * { grid-column: text; }\n@media (max-width: 768px) { d-article > d-math[block] { overflow-x: scroll;  // IE 10+\n overflow: hidden; } }\n')};
  var math = ${JSON.stringify('span.katex { font-size: 1.18em; }\n')};
  var print = ${JSON.stringify('@media print { d-article { display: block; } }\n')};
  const styles = base + layout + title + byline + article + math + print;
})();`;

export const distillBibliography=`@article{olah2020zoom,
  title={Zoom In: An Introduction to Circuits},
  author={Olah, Chris and Cammarata, Nick and Schubert, Ludwig},
  journal={Distill},
  year={2020},
  url={https://distill.pub/2020/circuits/zoom-in}
}
@misc{elhage2022toy,
  title = "Toy Models of {S}uperposition",
  author = {Elhage, Nelson and Hume, Tristan and Kaiser, {\\L}ukasz},
  year = 2022,
  journal = {Transformer Circuits Thread},
  url = {https://transformer-circuits.pub/2022/toy_model/index.html}
}`;

const figure=(id,caption,image)=>`<?xml version="1.0" encoding="utf-8"?>
<svg fill="none" height="120" viewBox="0 0 400 120" width="400" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
<g id="${id}"><rect fill="white" height="120" width="400"/>
${image?`<rect fill="url(#pattern_${id})" height="90" width="400"/>`:'<circle cx="60" cy="45" r="30" fill="#c35"/>'}
<text fill="#4D4D4D" font-family="Roboto" font-size="13"><tspan x="10" y="110">${caption}</tspan></text></g>
${image?`<defs><pattern height="1" id="pattern_${id}" patternContentUnits="objectBoundingBox" width="1">
<use transform="scale(0.025 0.0111)" xlink:href="#image_${id}"/></pattern>
<image height="90" id="image_${id}" width="40" xlink:href="./png/${image}"/></defs>`:''}</svg>`;

// A 32x20 PNG in a solid green.
export const distillPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAUCAIAAABj86gYAAAAIElEQVR4nGPQiAmgKWIYtWDUglELRi0YtWDUglELiEEATTwSH3AUN4AAAAAASUVORK5CYII=','base64');

// Object stores serve these with a generic content type, like the real site.
export const distillFiles=new Map([
  ['https://circuits.example/serve/distill.template.v2-relative.js',{body:distillTemplate,contentType:'application/javascript'}],
  ['https://circuits.example/2025/graphs/bibliography.bib',{body:distillBibliography,contentType:'binary/octet-stream'}],
  ['https://circuits.example/2025/graphs/figma/manifest.json',{body:JSON.stringify({svgs:['overview-svg.svg','metrics-svg.svg'],figures:['metrics-svg']}),contentType:'binary/octet-stream'}],
  ['https://circuits.example/2025/graphs/figma/overview-svg.svg',{body:figure('overview-svg','Overview diagram'),contentType:'binary/octet-stream'}],
  ['https://circuits.example/2025/graphs/figma/metrics-svg.svg',{body:figure('metrics-svg','Figure 00: Metrics by dictionary size.','metrics.png'),contentType:'binary/octet-stream'}],
  ['https://circuits.example/2025/graphs/png/metrics.png',{body:distillPng,contentType:'binary/octet-stream'}],
  ['https://circuits.example/2025/graphs/static_js/style.css',{body:'d-article p { color: rgb(20, 30, 40); }',contentType:'text/css'}],
]);

// Serves the fixture files. KaTeX's stylesheet and fonts come from the installed package.
export function distillLoader(readFile,requests=[]) {
  return async (url,kind)=>{
    requests.push(kind+' '+url.href);
    const file=distillFiles.get(url.href);
    if (file) return {url,body:Buffer.from(file.body),contentType:file.contentType};
    const katex=url.pathname.match(/\/npm\/katex@[\d.]+\/dist\/(katex\.min\.css|fonts\/[\w-]+\.woff2)$/);
    if (katex && url.hostname==='cdn.jsdelivr.net') {
      return {url,body:await readFile('node_modules/katex/dist/'+katex[1]),contentType:katex[1].endsWith('.css')?'text/css':'font/woff2'};
    }
    return null;
  };
}
