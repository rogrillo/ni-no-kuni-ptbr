/** BC7 (BPTC) block codec, bounded to what the menu textures need (Fase 3P).
 * decode: all 8 modes. Partition/anchor tables were derived empirically from a reference decoder and
 * match the published D3D11 tables. Decode-only: the 3P texture edits copy whole original blocks, so no encoder is needed. */
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const P2=[0xcccc,0x8888,0xeeee,0xecc8,0xc880,0xfeec,0xfec8,0xec80,0xc800,0xffec,0xfe80,0xe800,0xffe8,0xff00,0xfff0,0xf000,0xf710,0x008e,0x7100,0x08ce,0x008c,0x7310,0x3100,0x8cce,0x088c,0x3110,0x6666,0x366c,0x17e8,0x0ff0,0x718e,0x399c,0xaaaa,0xf0f0,0x5a5a,0x33cc,0x3c3c,0x55aa,0x9696,0xa55a,0x73ce,0x13c8,0x324c,0x3bdc,0x6996,0xc33c,0x9966,0x0660,0x0272,0x04e4,0x4e40,0x2720,0xc936,0x936c,0x39c6,0x639c,0x9336,0x9cc6,0x817e,0xe718,0xccf0,0x0fcc,0x7744,0xee22];
const A2=[15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,2,8,2,2,8,8,15,2,8,2,2,8,8,2,2,15,15,6,8,2,8,15,15,2,8,2,2,2,15,15,6,6,2,6,8,15,15,2,2,15,15,15,15,15,2,2,15];
const A3a=[3,3,15,15,8,3,15,15,8,8,6,6,6,5,3,3,3,3,8,15,3,3,6,10,5,8,8,6,8,5,15,15,8,15,3,5,6,10,8,15,15,3,15,5,15,15,15,15,3,15,5,5,5,8,5,10,5,10,8,13,15,12,3,3];
const A3b=[15,8,8,3,15,15,3,8,15,15,15,15,15,15,15,8,15,8,15,3,15,8,15,8,3,15,6,10,15,15,10,8,15,3,15,10,10,8,9,10,6,15,8,15,3,6,6,8,15,3,15,15,15,15,15,15,15,15,15,15,3,15,15,8];
const P3='0011001102212222 0001001122112221 0000200122112211 0222002200110111 0000000011221122 0011001100220022 0022002211111111 0011001122112211 0000000011112222 0000111111112222 0000111122222222 0012001200120012 0112011201120112 0122012201220122 0011011211221222 0011200122002220 0001001101121122 0111001120012200 0000112211221122 0022002200221111 0111011102220222 0001000122212221 0000001101220122 0000110022102210 0122012200110000 0012001211222222 0110122112210110 0000011012211221 0022110211020022 0110011020022222 0011012201220011 0000200022112221 0000000211221222 0222002200120011 0011001200220222 0120012001200120 0000111122220000 0120120120120120 0120201212010120 0011220011220011 0011112222000011 0101010122222222 0000000021212121 0022112200221122 0022001100220011 0220122102201221 0101222222220101 0000212121212121 0101010101012222 0222011102220111 0002111200021112 0000211221122112 0222011101110222 0002111211120002 0110011001102222 0000000021122112 0110011022222222 0022001100110022 0022112211220022 0000000000002112 0002000100020001 0222122202221222 0101222222222222 0111201122012220'.split(' ').map(s=>[...s].map(Number));
// NS,PB,RB,ISB,CB,AB,EPB,SPB,IB,IB2
const MODES=[[3,4,0,0,4,0,1,0,3,0],[2,6,0,0,6,0,0,1,3,0],[3,6,0,0,5,0,0,0,2,0],[2,6,0,0,7,0,1,0,2,0],[1,0,2,1,5,6,0,0,2,3],[1,0,2,0,7,8,0,0,2,2],[1,0,0,0,7,7,1,0,4,0],[2,6,0,0,5,5,1,0,2,0]];
const WEIGHTS={2:[0,21,43,64],3:[0,9,18,27,37,46,55,64],4:[0,4,9,13,17,21,26,30,34,38,43,47,51,55,60,64]};
const interp=(a,b,w)=>((64-w)*a+w*b+32)>>6;
const expand=(v,bits)=>{v<<=8-bits;return v|(v>>bits);};
class Reader{constructor(b){this.b=b;this.p=0;}get(n){let v=0;for(let i=0;i<n;i++){v|=((this.b[this.p>>3]>>(this.p&7))&1)<<i;this.p++;}return v;}}
const subsetOf=(ns,part,i)=>ns===1?0:ns===2?(P2[part]>>i)&1:P3[part][i];
const isAnchor=(ns,part,i)=>i===0||(ns===2&&i===A2[part])||(ns===3&&(i===A3a[part]||i===A3b[part]));

/** Decodes one 16-byte block into 64 RGBA bytes (row-major 4x4). Reserved mode (byte 0 = 0) -> transparent black. */
export function decodeBlock(block){
 check(block.length===16,'BC7 block must be 16 bytes');
 const out=new Uint8Array(64);let mode=0;while(mode<8&&!((block[0]>>mode)&1))mode++;
 if(mode===8)return out;
 const [NS,PB,RB,ISB,CB,AB,EPB,SPB,IB,IB2]=MODES[mode];const r=new Reader(block);r.get(mode+1);
 const part=r.get(PB),rot=r.get(RB),isb=r.get(ISB);
 const ep=[...Array(NS*2)].map(()=>[0,0,0,255]);
 for(let c=0;c<3;c++)for(const e of ep)e[c]=r.get(CB);
 if(AB)for(const e of ep)e[3]=r.get(AB);
 let cbits=CB,abits=AB;
 if(EPB){for(const e of ep){const p=r.get(1);for(let c=0;c<3;c++)e[c]=(e[c]<<1)|p;if(AB)e[3]=(e[3]<<1)|p;}cbits++;if(AB)abits++;}
 if(SPB){for(let s=0;s<NS;s++){const p=r.get(1);for(const e of [ep[2*s],ep[2*s+1]]){for(let c=0;c<3;c++)e[c]=(e[c]<<1)|p;if(AB)e[3]=(e[3]<<1)|p;}}cbits++;if(AB)abits++;}
 for(const e of ep){for(let c=0;c<3;c++)e[c]=expand(e[c],cbits);e[3]=AB?expand(e[3],abits):255;}
 const idx=[...Array(16)].map((_,i)=>r.get(isAnchor(NS,part,i)?IB-1:IB));
 const idx2=IB2?[...Array(16)].map((_,i)=>r.get(i===0?IB2-1:IB2)):null;
 for(let i=0;i<16;i++){const s=subsetOf(NS,part,i),e0=ep[2*s],e1=ep[2*s+1];
  let ci=idx[i],cb=IB,ai=idx[i],ab=IB;
  if(idx2){if(isb){ci=idx2[i];cb=IB2;}else{ai=idx2[i];ab=IB2;}}
  const wc=WEIGHTS[cb][ci],wa=WEIGHTS[ab][ai];
  const px=[interp(e0[0],e1[0],wc),interp(e0[1],e1[1],wc),interp(e0[2],e1[2],wc),interp(e0[3],e1[3],wa)];
  if(rot)[px[3],px[rot-1]]=[px[rot-1],px[3]];
  out.set(px,i*4);}
 return out;
}

/** Decodes a BC7 surface (row-major 4x4 blocks) into RGBA. */
export function decodeBc7(data,width,height){
 check(width%4===0&&height%4===0&&data.length===width*height,'Unsupported BC7 surface size');
 const out=Buffer.alloc(width*height*4),bw=width/4;
 for(let b=0;b<data.length/16;b++){const px=decodeBlock(data.subarray(b*16,b*16+16)),bx=(b%bw)*4,by=Math.floor(b/bw)*4;
  for(let i=0;i<16;i++)out.set(px.subarray(i*4,i*4+4),((by+(i>>2))*width+bx+(i&3))*4);}
 return out;
}
