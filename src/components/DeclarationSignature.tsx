import { useEffect, useState } from "react";
import { inkBounds, blackInk, SIGNATURE_HEIGHT_MM, SIGNATURE_GAP_MM } from "../../supabase/functions/send-tracking-email/signature-layout";

export default function DeclarationSignature({ image }: { image: string }) {
  const [cropped,setCropped]=useState<{source:string;image:string}|null>(null);
  useEffect(()=>{
    let cancelled=false;
    const source=new Image();
    source.onload=()=>{
      if(cancelled)return;
      try {
        const original=document.createElement("canvas");
        original.width=source.naturalWidth; original.height=source.naturalHeight;
        if(!original.width||!original.height||original.width>600||original.height>180)return;
        const ctx=original.getContext("2d");
        if(!ctx)return;
        ctx.drawImage(source,0,0);
        const bounds=inkBounds(ctx.getImageData(0,0,original.width,original.height).data,original.width,original.height,1);
        const output=document.createElement("canvas");
        output.width=bounds.width; output.height=bounds.height;
        const out=output.getContext("2d");
        if(!out)return;
        out.drawImage(original,bounds.x,bounds.y,bounds.width,bounds.height,0,0,bounds.width,bounds.height);
        const pixels=out.getImageData(0,0,output.width,output.height);
        blackInk(pixels.data,output.width);
        out.putImageData(pixels,0,0);
        setCropped({source:image,image:output.toDataURL("image/png")});
      } catch { /* Preserve original image if canvas is unavailable. */ }
    };
    source.src=image;
    return ()=>{cancelled=true;source.onload=null;};
  },[image]);
  return <div style={{width:"100%",height:`${SIGNATURE_HEIGHT_MM}mm`,display:"flex",justifyContent:"center",alignItems:"flex-end",marginBottom:`${SIGNATURE_GAP_MM}mm`,padding:"0 2mm",boxSizing:"border-box"}}>
    <img src={cropped?.source===image?cropped.image:image} alt="Assinatura do declarante" style={{display:"block",maxWidth:"100%",maxHeight:"100%",width:"100%",height:"100%",objectFit:"contain",objectPosition:"center bottom",filter:cropped?.source===image?undefined:"grayscale(1)"}} />
  </div>;
}
