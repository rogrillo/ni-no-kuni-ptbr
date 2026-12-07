import {parseTextCfg,nameHash,sha256} from './text-cfg.mjs';
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
export const FONT_ROLES=['SYSTEM_FONT','CAPTION_FONT','NAME_FONT','RUBY_FONT'];
export const packedUtf8=char=>BigInt('0x'+Buffer.from(char,'utf8').toString('hex')).toString();
/** Read-only font_set profile, including float32 fields unsupported by the text serializer. */
export function inspectFontSet(input){
 const b=Buffer.from(input),pool=b.readUInt32LE(4),size=b.readUInt32LE(8),count=b.readUInt32LE(0);
 check(count===4&&pool===176&&pool+size<=b.length,'Unsupported font_set header');
 return FONT_ROLES.map((role,i)=>{
  const o=16+i*40;check(b.readUInt32LE(o)===nameHash(role)&&b[o+4]===4&&b[o+5]===0x68,'Unsupported font role descriptor');
  const relative=Number(b.readBigUInt64LE(o+8)),start=pool+relative,end=b.indexOf(0,start);check(relative<size&&end>=start&&end<pool+size,'Font path outside pool');
  check(b.readUInt32LE(o+20)===0&&b.readUInt32LE(o+28)===0,'Unknown font float representation');
  return {role,path:new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(start,end)),floatParameters:[b.readFloatLE(o+16),b.readFloatLE(o+24)],scalarParameter:b.readBigUInt64LE(o+32).toString(),recordOffset:o};
 });
}
export function inspectGlyphFont(input,sample){
 const bytes=Buffer.from(input),model=parseTextCfg(bytes),glyphs=model.records.filter(r=>r.typeName==='CHR'),inf=model.records.find(r=>r.typeName==='INF');
 check(inf&&inf.fields.length===5&&glyphs.length>0,'Unsupported INF/CHR layout');
 check(glyphs.every(r=>r.fields.length===8&&r.fields.every(f=>f.type===1)),'Unsupported CHR layout');
 const byKey=new Map(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 for(const r of glyphs){let hex=BigInt(r.fields[1].value).toString(16);check(hex.length<=8,'Wide glyph key');if(hex.length%2)hex='0'+hex;
  const char=decoder.decode(Buffer.from(hex,'hex'));check([...char].length===1,'CHR key not one UTF-8 scalar');
  const rows=byKey.get(r.fields[1].value)??[];rows.push(r);byKey.set(r.fields[1].value,rows);
 }
 const coverage=[...sample].map(char=>{
  const matches=byKey.get(packedUtf8(char))??[];
  return {char,unicode:'U+'+char.codePointAt(0).toString(16).toUpperCase().padStart(4,'0'),utf8Hex:Buffer.from(char).toString('hex'),found:!!matches.length,
   entries:matches.map(r=>({offset:r.offset,slots:r.fields.map(f=>f.value)}))};
 });
 const width=Number(inf.fields[2].value),height=Number(inf.fields[3].value),kern=model.records.filter(r=>r.typeName==='KERN'),ki=model.records.find(r=>r.typeName==='KERNINF');
 check(!ki||Number(ki.fields[0].value)===kern.length,'Kerning count differs');
 check(glyphs.every(r=>Number(r.fields[2].value)+Number(r.fields[4].value)<=width&&Number(r.fields[3].value)<height),'Candidate glyph coordinates out of bounds');
 const cellMap=new Map();for(const r of glyphs){const key=r.fields[2].value+','+r.fields[3].value;const list=cellMap.get(key)??[];list.push(r);cellMap.set(key,list);}
 const metrics={candidateCoordinateBoundsPassed:true,slot7Values:[...new Set(glyphs.map(r=>r.fields[7].value))],samePositionDifferentSlot7:[...cellMap.values()].filter(g=>new Set(g.map(r=>r.fields[7].value)).size>1).length,
   slot5SignedRange:[Math.min(...glyphs.map(r=>Number(BigInt.asIntN(64,BigInt(r.fields[5].value))))),Math.max(...glyphs.map(r=>Number(BigInt.asIntN(64,BigInt(r.fields[5].value)))))],
   slot6Range:[Math.min(...glyphs.map(r=>Number(r.fields[6].value))),Math.max(...glyphs.map(r=>Number(r.fields[6].value)))]};
 return {sha256:sha256(bytes),records:model.records.length,glyphCount:glyphs.length,infDeclaredGlyphValue:Number(inf.fields[1].value),infCountMatches:glyphs.length===Number(inf.fields[1].value),infRaw:inf.fields.map(f=>f.value),atlasCandidateDimensions:{width,height},coverage,missing:coverage.filter(c=>!c.found).map(c=>c.char),
   metrics,kerning:{count:kern.length,keysFoundInGlyphMap:kern.filter(r=>byKey.has(r.fields[0].value)&&byKey.has(r.fields[1].value)).length,
    samples:kern.slice(0,8).map(r=>({raw:r.fields.map(f=>f.value),signedCandidate:BigInt.asIntN(64,BigInt(r.fields[2].value)).toString()}))},
   compositionMarks:['\u0300','\u0301','\u0302','\u0303','\u0308','\u0327'].map(char=>({unicode:'U+'+char.codePointAt(0).toString(16).padStart(4,'0'),found:byKey.has(packedUtf8(char))})),
   nfdSamples:['ã','Ã','õ','ç'].map(char=>({nfc:char,nfdCodepoints:[...char.normalize('NFD')].map(c=>'U+'+c.codePointAt(0).toString(16).padStart(4,'0')),allComponentsFound:[...char.normalize('NFD')].every(c=>byKey.has(packedUtf8(c)))}))};
}

/** Bounded inspection of scalar/float style configs; deliberately no serializer. */
export function inspectFontConfig(input){
 const b=Buffer.from(input),pool=b.readUInt32LE(4),size=b.readUInt32LE(8),count=b.readUInt32LE(0);check(pool+size<=b.length&&count<10000,'Font config bounds');
 const aux=Math.ceil((pool+size)/16)*16;check(aux+16<=b.length,'Font config auxiliary bounds');
 const nc=b.readUInt32LE(aux+4),no=b.readUInt32LE(aux+8),ns=b.readUInt32LE(aux+12);check(aux+no+ns<=b.length&&16+nc*8<=no,'Font config names bounds');
 const names=new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(aux+no,aux+no+ns)).split('\0').slice(0,-1);check(names.length===nc,'Font config name count');
 const schema=new Map(names.map((name,i)=>{check(nameHash(name)===b.readUInt32LE(aux+16+i*8),'Font config name hash');return [nameHash(name),name];}));
 const records=[];let cursor=16;
 for(let i=0;i<count;i++){
  const n=b[cursor+4],h=Math.ceil((5+Math.ceil(n/4))/4)*4;check(cursor+h+n*8<=pool,'Font config record bounds');
  const fields=[];
  for(let j=0;j<n;j++){
   const type=(b[cursor+5+Math.floor(j/4)]>>>(2*(j%4)))&3,o=cursor+h+j*8,raw=b.subarray(o,o+8),u=raw.readBigUInt64LE();let value=u.toString();
   if(type===0&&u!==0xffffffffffffffffn){check(u<BigInt(size),'Font config string reference');const start=pool+Number(u),end=b.indexOf(0,start);check(end>=start&&end<pool+size,'Font config unterminated string');value=new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(start,end));}
   if(type===2){check(raw.readUInt32LE(4)===0,'Unknown float padding');value=raw.readFloatLE();}
   check(type<=2,'Unknown style field type');fields.push({type,value,rawHex:raw.toString('hex')});
  }
  const name=schema.get(b.readUInt32LE(cursor));check(name,'Unknown font config record type');records.push({offset:cursor,type:name,fields});cursor+=h+n*8;
 }
 return {sha256:sha256(b),schema:names,records,stringReferences:records.flatMap(r=>r.fields.filter(f=>f.type===0&&f.value!=='18446744073709551615').map(f=>f.value))};
}
