function safeDiagnosticValue(value){
 const raw=String(value??"").replace(/[\u0000-\u001f\u007f]/g," ").trim();
 return raw.replace(/[A-Za-z0-9_-]{43}/g,token=>/[A-Z]/.test(token)&&/[a-z]/.test(token)&&/[0-9_-]/.test(token)?"[redacted-token]":token).replace(/[0-9a-f]{64}/gi,"[redacted-hash]").slice(0,240);
}
function safeStack(error){
 const raw=String(error?.stack||"").split("\n").slice(0,6).join(" | ");
 return safeDiagnosticValue(raw).slice(0,900);
}
function emit(log,message){try{if(typeof log==="function")log(message)}catch{}}
export async function runPairwiseContactImportStep(phase,operation,log=()=>{}){
 if(typeof phase!=="string"||!/^[a-z][a-z0-9_]{0,63}$/.test(phase))throw new TypeError("Invalid contact-import diagnostic phase.");
 if(typeof operation!=="function")throw new TypeError("A contact-import operation is required.");
 emit(log,"[contact import] phase="+phase+" started.");
 try{const result=await operation();emit(log,"[contact import] phase="+phase+" completed.");return result;}
 catch(error){
  const name=safeDiagnosticValue(error?.name||"Error"),message=safeDiagnosticValue(error?.message||error);
  const code=safeDiagnosticValue(error?.code||""),rawStatus=error?.context?.status??error?.status;
  const status=Number.isFinite(Number(rawStatus))?String(Number(rawStatus)):"",cause=safeDiagnosticValue(error?.cause?.message||"");
  const stack=safeStack(error);
  if(error&&typeof error==="object"){try{Object.defineProperty(error,"contactImportPhase",{value:phase,configurable:true})}catch{}}
  emit(log,"[contact import] phase="+phase+" failed; error_name="+name+"; error_message="+message+"; error_code="+code+"; http_status="+status+(cause?"; cause="+cause:"")+(stack?"; stack="+stack:"")+".");
  throw error;
 }
}
