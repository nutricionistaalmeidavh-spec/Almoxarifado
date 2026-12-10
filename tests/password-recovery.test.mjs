import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStockRepository } from '../src/domain/stock/repository.mjs';
import { createAuthService } from '../src/domain/auth/auth-service.mjs';

test('recuperação do administrador existente conserva identidade e revoga sessões',()=>{
  const repository=createMemoryStockRepository({users:[{id:'local-admin',name:'Admin',login:'admin',role:'ADMIN',active:true}]});
  const auth=createAuthService({repository});
  auth.bootstrapAdmin('Anterior12345');
  const old=auth.authenticate('admin','Anterior12345');
  const separate=createAuthService({repository});
  const result=separate.recoverLocalAdmin('NovaSenha12345');
  assert.equal(result.id,'local-admin');
  assert.equal(repository.listUsers().length,1);
  assert.throws(()=>auth.session(old.token));
  assert.throws(()=>auth.authenticate('admin','Anterior12345'));
  assert.equal(auth.authenticate('admin','NovaSenha12345').user.id,'local-admin');
});
test('somente administrador redefine senha de outro usuário',()=>{
  const repository=createMemoryStockRepository({users:[{id:'local-admin',name:'Admin',login:'admin',role:'ADMIN',active:true}]});
  const auth=createAuthService({repository});
  auth.bootstrapAdmin('Anterior12345');
  const admin=auth.authenticate('admin','Anterior12345');
  const user=auth.createUser(admin.token,{name:'Operador',login:'op',role:'LEITURA',password:'Operador12345'});
  const op=auth.authenticate('op','Operador12345');
  assert.throws(()=>auth.resetUserPassword(op.token,'local-admin','Invasao12345'));
  auth.resetUserPassword(admin.token,user.id,'NovaSenha12345');
  assert.throws(()=>auth.session(op.token));
  assert.equal(auth.authenticate('op','NovaSenha12345').user.id,user.id);
});

test('SQLite existente preserva produtos e saldos após redefinir e reabrir',async()=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createSqliteStockRepository}=await import('../src/domain/stock/sqlite-repository.mjs');
  const dir=mkdtempSync(join(tmpdir(),'almox-recovery-'));
  const dbPath=join(dir,'almox.sqlite');
  let repository=createSqliteStockRepository({dbPath});
  try{
    createAuthService({repository}).bootstrapAdmin('Anterior12345');
    repository.saveProduct({id:'p1',sku:'P1',name:'Produto existente',unit:'UN',active:true});
    repository.setBalance('p1','main',17);
    repository.close();repository=createSqliteStockRepository({dbPath});
    const before=repository.exportState();
    createAuthService({repository}).recoverLocalAdmin('NovaSenha12345');
    repository.close();repository=createSqliteStockRepository({dbPath});
    const after=repository.exportState();
    const {users:oldUsers,...oldStock}=before;
    const {users:newUsers,...newStock}=after;
    assert.deepEqual(newStock,oldStock);
    assert.equal(newUsers[0].id,oldUsers[0].id);
    assert.equal(createAuthService({repository}).authenticate('admin','NovaSenha12345').user.id,'local-admin');
  }finally{repository.close();rmSync(dir,{recursive:true,force:true});}
});
