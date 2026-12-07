import {sha256} from './text-cfg.mjs';
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
/** Read-only HP10 profile observed in the three menu packages. No archive writer. */
export function inspectHp10(input){
 const b=Buffer.from(input);check(b.length>=32&&b.subarray(0,4).toString('ascii')==='HP10','Not an HP10 package');
 const count=b.readUInt32LE(4),namesBase=b.readUInt32LE(16),headerEnd=b.readUInt32LE(12),alignment=b.readUInt32LE(20);
 check(count>0&&count<=4096&&alignment>=16&&alignment<=65536&&(alignment&(alignment-1))===0,'Unsupported HP10 profile');
 check(32+count*32<=namesBase&&namesBase<headerEnd&&headerEnd<=b.length,'Invalid index/name bounds');
 const dataBase=Math.ceil(headerEnd/alignment)*alignment;check(dataBase<=b.length,'Invalid payload base');
 const members=[];
 for(let i=0;i<count;i++){
  const o=32+i*32,offset=b.readUInt32LE(o+16),size=b.readUInt32LE(o+20),no=namesBase+b.readUInt32LE(o+24),end=b.indexOf(0,no);
  check(no>=namesBase&&end>=no&&end<headerEnd,'Invalid member name bounds');
  const name=new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(no,end)),start=dataBase+offset;
  check(size>0&&start>=dataBase&&start+size<=b.length,'Invalid member payload bounds');
  for(const m of members)check(start+size<=m.start||start>=m.start+m.size,'Overlapping member payloads');
  const bytes=b.subarray(start,start+size);
  members.push({index:i,name,start,size,relativePayloadOffset:offset,indexOffset:o,opaqueIndexHex:b.subarray(o,o+16).toString('hex'),unknownWord:b.readUInt32LE(o+28),sha256:sha256(bytes),bytes});
 }
 return {count,namesBase,headerEnd,alignment,dataBase,uninterpretedHeaderWord:b.readUInt32LE(8),sha256:sha256(b),members};
}
