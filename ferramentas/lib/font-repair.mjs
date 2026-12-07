import {isDeepStrictEqual} from 'node:util';
import {parseTextCfg,serializeTextCfg,sha256,nameHash} from './text-cfg.mjs';
import {packedUtf8} from './font-inspect.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const freeze=o=>{for(const v of Object.values(o))if(v&&typeof v==='object')freeze(v);return Object.freeze(o);};
export const PTBR_SAMPLE='áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÜÇ';
export const FONT_REPAIR_PROFILE=freeze({format:'font-tilde-1b6-v1',files:[
 {path:'data/font/ft_noto.cfg.bin',sha256:'5b7aef11427fdfcc6fc94c0b25c5cefbe54e59c39dc139f400c0ce2ccc1ed344'},
 {path:'data/font/ft_noto.p3igg',sha256:'fb2480de4ba230644c25ca942e48677b9e26086a734a3ca7f73839a672c06e5d'},
 {path:'data/font/ft_noto_bree.cfg.bin',sha256:'985c8d5f57a5cf10984886e1a4e5c2fe3a3f7c58397b63da9543fadb915f879f'},
 {path:'data/font/ft_noto_bree.p3igg',sha256:'85d3bbd3cbfbac24dde5463251a76031589fc53df13c27cd96119ce2512bcdc1'}
],references:[
 {path:'data/font/ft_noto.p3img',sha256:'0fe5df3076798412f67d5050d6f40861a569d00ad84ed3df441b8508143cb9c2'},
 {path:'data/font/ft_noto_bree.p3img',sha256:'b39a9ea913c3bd73acb8fad33156724e3dbb6aefabf47de6d0f17d22ecd7c42e'}
]});

/** Specific scalar font table profile; original generic CFG serializer remains unchanged. */
export function parseFontTable(bytes){
 const model=parseTextCfg(bytes);
 check(model.strings.length===0,'Font table must not contain a text pool');
 const groups=model.records.map(r=>r.typeName);
 check(groups[0]==='INF'&&groups.at(-1)==='END','Unsupported font table envelope');
 check(model.records.filter(r=>r.typeName==='INF').length===1&&model.records.filter(r=>r.typeName==='KERNINF').length===1,'Font singleton count');
 const count={INF:5,CHR:8,KERNINF:1,KERN:3,END:0};
 for(const r of model.records)check(r.typeName in count&&r.fields.length===count[r.typeName]&&r.fields.every(f=>f.type===1),'Unsupported font scalar schema');
 const inf=model.records[0],glyphs=model.records.filter(r=>r.typeName==='CHR'),kern=model.records.filter(r=>r.typeName==='KERN');
 check(Number(inf.fields[1].value)===glyphs.length,'Unsupported font INF glyph count');
 check(Number(model.records.find(r=>r.typeName==='KERNINF').fields[0].value)===kern.length,'Font kerning count');
 // Bree has a pre-existing duplicate key; retain physical rows and require uniqueness only for edited keys.
 return model;
}
export function serializeFontTable(model){return serializeTextCfg(model);}

/** Bounded PC atlas profile: original 256-byte descriptor plus four interleaved 8-bit planes. */
export function decodeFontAtlas(metadata,payload){
 const h=Buffer.from(metadata),b=Buffer.from(payload);
 check(h.length===256&&h.subarray(0,4).equals(Buffer.from('img\0')),'Unsupported p3img header');
 check(h.readUInt32LE(4)===144&&h.readUInt32LE(16)===144,'Unsupported p3img descriptor placement');
 const width=h.readUInt16LE(184),height=h.readUInt16LE(186);
 check(width===2048&&height===2048&&h.readUInt32LE(188)===1,'Unsupported font atlas dimensions/layers');
 check(h.subarray(176,184).toString('hex')==='a5010200e4aa0000','Unsupported p3img pixel descriptor');
 const end=h.indexOf(0,212);check(end>212&&end<=256,'Unterminated atlas basename');
 check(h.readUInt32LE(144)===nameHash(h.subarray(212,end).toString('utf8')),'Atlas basename identity mismatch');
 check(h.readUInt32LE(8)===b.length&&h.readUInt32LE(168)===b.length&&h.readUInt32LE(192)===width*4&&b.length===width*height*4,'Atlas payload/stride bounds');
 const planes=Array.from({length:4},()=>Buffer.alloc(width*height));
 for(let i=0;i<width*height;i++)for(let c=0;c<4;c++)planes[c][i]=b[i*4+c];
 return {format:'ninokuni-font-atlas-pc-v1',width,height,metadataHex:h.toString('hex'),planes};
}
export function encodeFontAtlas(model){
 check(model?.format==='ninokuni-font-atlas-pc-v1'&&model.width===2048&&model.height===2048&&model.planes?.length===4,'Invalid atlas model');
 const size=model.width*model.height;
 check(model.planes.every(p=>(Buffer.isBuffer(p)||p instanceof Uint8Array)&&p.length===size),'Atlas plane bounds');
 const payload=Buffer.alloc(size*4);for(let i=0;i<size;i++)for(let c=0;c<4;c++)payload[i*4+c]=model.planes[c][i];
 const metadata=Buffer.from(model.metadataHex,'hex');decodeFontAtlas(metadata,payload);
 return {metadata,payload};
}
const slots=r=>r.fields.map(f=>Number(BigInt.asIntN(64,BigInt(f.value))));
export function glyphRecord(model,char){const rows=model.records.filter(r=>r.typeName==='CHR'&&r.fields[1].value===packedUtf8(char));check(rows.length===1,'Missing/ambiguous glyph '+char);return rows[0];}
export function glyphPixels(table,atlas,char){
 const r=glyphRecord(table,char),v=slots(r),height=Number(table.records[0].fields[0].value),[x,y,w,channel]=[v[2],v[3],v[4],v[7]];
 check(channel>=0&&channel<4&&x>=1&&y>=1&&w>0&&x+w<atlas.width&&y+height<atlas.height,'Glyph rectangle bounds');
 const pixels=Buffer.alloc(w*height);for(let j=0;j<height;j++)atlas.planes[channel].copy(pixels,j*w,(y+j)*atlas.width+x,(y+j)*atlas.width+x+w);
 return {width:w,height,channel,pixels,slots:v};
}
function rowBounds(g){const rows=[];for(let y=0;y<g.height;y++){const xs=[];for(let x=0;x<g.width;x++)if(g.pixels[y*g.width+x])xs.push(x);if(xs.length)rows.push({y,x0:xs[0],x1:xs.at(-1)});}check(rows.length>0,'Empty source glyph');return rows;}

/** Copy the native tilde above the unchanged a/A; no scaling, resampling or foreign font pixels. */
export function composeTilde(table,atlas,baseChar,donorChar){
 const base=glyphPixels(table,atlas,baseChar),donor=glyphPixels(table,atlas,donorChar),rows=rowBounds(donor);
 let end=1;while(end<rows.length&&rows[end].y===rows[end-1].y+1)end++;
 check(end<rows.length&&rows[end].y-rows[end-1].y>=3,'Tilde must be an isolated top band');
 const mark=rows.slice(0,end),firstBase=rowBounds(base)[0].y;
 check(rows[end].y===firstBase&&mark.at(-1).y<firstBase-1,'Donor baseline/mark separation differs');
 const minX=Math.min(...mark.map(r=>r.x0)),maxX=Math.max(...mark.map(r=>r.x1)),markWidth=maxX-minX+1;
 check(markWidth<=base.width,'Tilde wider than base');
 const targetX=Math.floor((base.width-markWidth)/2),pixels=Buffer.from(base.pixels);
 for(const row of mark)for(let x=minX;x<=maxX;x++){
  const value=donor.pixels[row.y*donor.width+x],dest=row.y*base.width+targetX+x-minX;
  check(pixels[dest]===0,'Tilde overlaps base glyph');pixels[dest]=value;
 }
 return {...base,pixels,recipe:{base:baseChar,donor:donorChar,markRows:[mark[0].y,mark.at(-1).y],donorX:[minX,maxX],targetX,basePixelsUnchanged:true,markPixelsUnscaled:true}};
}
function freeCell(table,atlas,channel,w,h){
 const W=atlas.width,H=atlas.height,occupied=new Uint8Array(W*H);
 // Reserve every existing CHR rectangle even if its pixels are blank, with a one-pixel guard.
 for(const r of table.records.filter(r=>r.typeName==='CHR')){
  const v=slots(r);if(v[7]!==channel)continue;
  check(v[2]>=1&&v[3]>=1&&v[2]+v[4]<W&&v[3]+h<H,'Existing CHR guard bounds');
  for(let y=v[3]-1;y<=v[3]+h;y++)occupied.fill(1,y*W+v[2]-1,y*W+v[2]+v[4]+1);
 }
 for(let i=0;i<occupied.length;i++)if(atlas.planes[channel][i])occupied[i]=1;
 const stride=W+1,prefix=new Uint32Array(stride*(H+1));
 for(let y=0;y<H;y++){let sum=0;for(let x=0;x<W;x++){sum+=occupied[y*W+x];prefix[(y+1)*stride+x+1]=prefix[y*stride+x+1]+sum;}}
 for(let y=1;y+h<H;y++)for(let x=1;x+w<W;x++){
  const x0=x-1,y0=y-1,x1=x+w+1,y1=y+h+1;
  if(prefix[y1*stride+x1]-prefix[y0*stride+x1]-prefix[y1*stride+x0]+prefix[y0*stride+x0]===0)return {x,y,channel,width:w,height:h,guard:1};
 }
 throw Error('No verified free atlas cell');
}
function setField(r,index,value){const f=r.fields[index];f.value=BigInt(value).toString();const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(value));f.rawHex=b.toString('hex');}
function addGlyph(table,atlas,char,base,donor){
 check(!table.records.some(r=>r.typeName==='CHR'&&r.fields[1].value===packedUtf8(char)),'Glyph already exists');
 const g=composeTilde(table,atlas,base,donor),cell=freeCell(table,atlas,g.channel,g.width,g.height);
 for(let y=0;y<g.height;y++)g.pixels.copy(atlas.planes[cell.channel],(cell.y+y)*atlas.width+cell.x,y*g.width,(y+1)*g.width);
 const r=structuredClone(glyphRecord(table,base));setField(r,1,packedUtf8(char));setField(r,2,cell.x);setField(r,3,cell.y);
 // Preserve original order, including Bree's existing exceptional CHR. Insert after matching circumflex.
 const after=table.records.indexOf(glyphRecord(table,base==='a'?'â':'Â'));
 check(table.records[after+1].fields[1].value===packedUtf8(base==='a'?'ä':'Ä'),'Unexpected insertion neighborhood');
 table.records.splice(after+1,0,r);table.records.forEach((r,i)=>r.index=i);
 setField(table.records[0],1,Number(table.records[0].fields[1].value)+1);
 // Two additions are serialized together; their 144 bytes keep original alignment and padding.
 return {char,key:packedUtf8(char),cell,metrics:g.slots.slice(4),recipe:g.recipe};
}
function repairOne(stem,originals){
 const prefix='data/font/'+stem,cfg=originals.get(prefix+'.cfg.bin'),payload=originals.get(prefix+'.p3igg'),meta=originals.get(prefix+'.p3img');
 const table=parseFontTable(cfg),atlas=decodeFontAtlas(meta,payload);
 check(serializeFontTable(JSON.parse(JSON.stringify(table))).equals(cfg),'Original font table round-trip failed');
 const roundtrip=encodeFontAtlas(atlas);check(roundtrip.metadata.equals(meta)&&roundtrip.payload.equals(payload),'Original atlas round-trip failed');
 const oldTable=structuredClone(table),oldAtlas=atlas.planes.map(p=>Buffer.from(p));
 const added=[addGlyph(table,atlas,'ã','a','õ'),addGlyph(table,atlas,'Ã','A','Õ')];
 const newCfg=serializeFontTable(table),newPayload=encodeFontAtlas(atlas).payload,parsed=parseFontTable(newCfg);
 check(serializeFontTable(JSON.parse(JSON.stringify(parsed))).equals(newCfg),'Modified table round-trip failed');
 const decoded=decodeFontAtlas(meta,newPayload);check(encodeFontAtlas(decoded).payload.equals(newPayload),'Modified atlas round-trip failed');
 const oldRecords=oldTable.records.filter(r=>r.typeName!=='INF'),newRecords=parsed.records.filter(r=>r.typeName!=='INF'&&!(r.typeName==='CHR'&&['50083','50051'].includes(r.fields[1].value)));
 const recordData=rows=>rows.map(r=>({headerHex:r.headerHex,fields:r.fields}));
 check(isDeepStrictEqual(recordData(oldRecords),recordData(newRecords)),'Existing font records changed');
 for(let i=0;i<5;i++)if(i!==1)check(oldTable.records[0].fields[i].rawHex===parsed.records[0].fields[i].rawHex,'Existing INF metrics changed');
 check(oldTable.auxiliaryHex===parsed.auxiliaryHex&&oldTable.footerHex===parsed.footerHex,'Opaque font bytes changed');
 let changedBytes=0;
 for(let c=0;c<4;c++)for(let i=0;i<atlas.width*atlas.height;i++)if(oldAtlas[c][i]!==decoded.planes[c][i]){
  changedBytes++;const x=i%atlas.width,y=Math.floor(i/atlas.width);
  check(oldAtlas[c][i]===0&&added.some(g=>g.cell.channel===c&&x>=g.cell.x&&x<g.cell.x+g.cell.width&&y>=g.cell.y&&y<g.cell.y+g.cell.height),'Unexpected atlas byte changed');
 }
 const regression=[...PTBR_SAMPLE].map(char=>{
  const g=glyphPixels(parsed,decoded,char),isNew=char==='ã'||char==='Ã';
  if(!isNew){const before=glyphPixels(oldTable,{...atlas,planes:oldAtlas},char);check(before.pixels.equals(g.pixels)&&isDeepStrictEqual(before.slots,g.slots),'Existing PT-BR glyph changed');}
  return {char,present:true,pixelsNonzero:g.pixels.some(v=>v!==0),existingPixelsAndMetricsPreserved:!isNew,pixelSha256:sha256(g.pixels)};
 });check(regression.every(r=>r.pixelsNonzero),'Empty regression glyph');
 return {cfg:newCfg,payload:newPayload,validation:{font:stem,originalRoundtrip:true,modifiedRoundtrip:true,added,changedAtlasBytes:changedBytes,existingRecordsPreserved:oldRecords.length,kerningUnchanged:true,atlasMetadataUnchanged:true,regression,visualStatus:'offline pixel inspection only; game playtest pending'}};
}
export function buildFontRepair(originals){
 check(originals instanceof Map,'Expected original resource Map');
 for(const row of [...FONT_REPAIR_PROFILE.files,...FONT_REPAIR_PROFILE.references])check(originals.has(row.path)&&sha256(originals.get(row.path))===row.sha256,'Unknown font baseline: '+row.path);
 const files=new Map(),validation=[];
 for(const stem of ['ft_noto','ft_noto_bree']){const r=repairOne(stem,originals);files.set('data/font/'+stem+'.cfg.bin',r.cfg);files.set('data/font/'+stem+'.p3igg',r.payload);validation.push(r.validation);}
 return {files,validation};
}
export function validateFontRepair(originals,modified){
 check(modified instanceof Map&&modified.size===4,'Unexpected font payload count');
 const expected=buildFontRepair(originals);
 for(const [name,bytes] of expected.files)check(modified.has(name)&&Buffer.from(modified.get(name)).equals(bytes),'Unauthorized font transformation: '+name);
 return {passed:true,fonts:expected.validation};
}
