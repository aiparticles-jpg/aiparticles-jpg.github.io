'use strict';
const INSTANCE_ID=(crypto.randomUUID?crypto.randomUUID():String(Date.now())+'-'+Math.random().toString(36).slice(2));
const ports=new Map();
function broadcast(data){for(const [port] of ports){try{port.postMessage(data)}catch{ports.delete(port)}}}
function announceCount(){broadcast({type:'COUNT',count:ports.size})}
onconnect=event=>{
 const port=event.ports[0];
 port.onmessage=message=>{
  const data=message.data||{};
  if(data.type==='HELLO'){
   ports.set(port,{tabId:String(data.tabId||'unknown')});
   port.postMessage({type:'READY',instanceId:INSTANCE_ID});
   broadcast({type:'PEER',tabId:String(data.tabId||'unknown')});
   announceCount();
  }else if(data.type==='BROADCAST'){
   broadcast({type:'MESSAGE',tabId:String(data.tabId||'unknown'),text:String(data.text||'').slice(0,200)});
  }else if(data.type==='PING'){
   port.postMessage({type:'PONG',instanceId:INSTANCE_ID});
  }
 };
 port.onmessageerror=()=>{ports.delete(port);announceCount()};
 port.start();
};
