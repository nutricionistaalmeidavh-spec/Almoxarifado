import test from 'node:test';
import assert from 'node:assert/strict';
import { networkAccess } from '../src/platform/network-access.mjs';
const interfaces={Loopback:[{family:'IPv4',address:'127.0.0.1',internal:true}],Ethernet:[{family:'IPv4',address:'192.168.1.20',internal:false},{family:'IPv6',address:'fe80::1',internal:false}],WiFi:[{family:4,address:'10.0.0.9',internal:false}],Public:[{family:'IPv4',address:'8.8.8.8',internal:false}],LinkLocal:[{family:'IPv4',address:'169.254.1.2',internal:false}]};
test('detects private LAN addresses using actual listening port',()=>{assert.deepEqual(networkAccess({address:'0.0.0.0',port:4512},interfaces).links.map(x=>x.url),['http://192.168.1.20:4512','http://10.0.0.9:4512']);});
test('does not advertise a loopback-only or stopped server',()=>{assert.deepEqual(networkAccess({address:'127.0.0.1',port:4173},interfaces).links,[]);assert.deepEqual(networkAccess(null,interfaces).links,[]);});
test('advertises only the bound interface for a specifically bound server',()=>{assert.deepEqual(networkAccess({address:'10.0.0.9',port:4173},interfaces).links.map(x=>x.url),['http://10.0.0.9:4173']);});
