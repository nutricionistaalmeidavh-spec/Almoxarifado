import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
function privateIPv4(ip){if(!isIPv4(ip))return false;const [a,b]=ip.split('.').map(Number);return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);}
export function networkAccess(listener,interfaces=networkInterfaces()){
  const port=listener?.port, bound=listener?.address;
  const links=[];
  if(!Number.isInteger(port)||port<1||port>65535)return{links};
  const wildcard=bound==='0.0.0.0'||bound==='::';
  for(const [name,entries] of Object.entries(interfaces))for(const entry of entries??[]){
    if(entry.internal||!privateIPv4(entry.address)||(!wildcard&&bound!==entry.address))continue;
    const url=`http://${entry.address}:${port}`;
    if(!links.some(link=>link.url===url))links.push({name,url});
  }
  return{links};
}
