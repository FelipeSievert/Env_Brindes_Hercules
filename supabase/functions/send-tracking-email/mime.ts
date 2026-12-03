function base64(bytes: Uint8Array): string {
 let binary="";
 for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
 return btoa(binary);
}
export function encode(value:string){return base64(new TextEncoder().encode(value)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");}
type PdfAttachment={filename:string;bytes:Uint8Array};
export function buildMessage(sender:string,to:string,text:string,attachment?:PdfAttachment,cc=""){
 if(!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender)||!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) throw new Error("Endereço de e-mail inválido.");
 if(cc && (cc.length>254 || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(cc) || cc.toLowerCase()===to.toLowerCase())) throw new Error("E-mail em cópia inválido.");
 const headers=[`From: ${sender}`,`To: ${to}`,...(cc?[`Cc: ${cc}`]:[]),`Subject: =?UTF-8?B?${btoa("Codigo de rastreio - Hercules")}?=`,"MIME-Version: 1.0"];
 const message=base64(new TextEncoder().encode(text));
 if(!attachment)return encode([...headers,"Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",message].join("\r\n"));
 if(!/^[a-zA-Z0-9_.-]{1,100}\.pdf$/.test(attachment.filename)||attachment.bytes.length===0||attachment.bytes.length>10*1024*1024)throw new Error("Anexo PDF inválido ou muito grande.");
 const boundary="hercules_"+crypto.randomUUID().replaceAll("-","");
 const fold=(value:string)=>value.match(/.{1,76}/g)?.join("\r\n")??"";
 return encode([...headers,`Content-Type: multipart/mixed; boundary="${boundary}"`,"",
  `--${boundary}`,"Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",fold(message),
  `--${boundary}`,`Content-Type: application/pdf; name="${attachment.filename}"`,
  `Content-Disposition: attachment; filename="${attachment.filename}"`,"Content-Transfer-Encoding: base64","",fold(base64(attachment.bytes)),`--${boundary}--`,""].join("\r\n"));
}
