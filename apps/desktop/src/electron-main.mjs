import path from 'node:path';
import { app, BrowserWindow, dialog, shell, Menu } from 'electron';
import { randomBytes } from 'node:crypto';
import { createAuthService } from '../../../src/domain/auth/auth-service.mjs';
import { createBackupService } from '../../../src/domain/backup/backup-service.mjs';
import edition from './edition.json' with { type: 'json' };
import { promptForDesktopUpdate, readUpdateFeedUrl } from './update-controller.mjs';
import { createAlmoxarifadoDesktopRuntime } from '../../../src/platform/desktop-runtime.mjs';

let runtime;
let mainWindow;
let shuttingDown=false;
let recovering=false;
async function recoverPassword(){
  if(recovering||!runtime?.repository||!mainWindow)return;
  recovering=true;
  try{
    const answer=await dialog.showMessageBox(mainWindow,{type:'warning',title:'Recuperar senha',message:'Redefinir a senha do administrador local?',detail:'Use apenas se você for o responsável pela base deste computador. Será criado um backup e a senha anterior deixará de funcionar. Produtos e movimentações serão preservados.',buttons:['Cancelar','Redefinir senha'],defaultId:0,cancelId:0,noLink:true});
    if(answer.response!==1)return;
    const auth=createAuthService({repository:runtime.repository});
    if(auth.needsBootstrap())throw new Error('Configure a senha na tela de primeiro acesso.');
    const backup=createBackupService({repository:runtime.repository,backupDir:runtime.paths.backups});
    // A confirmação é nativa; nenhum endpoint HTTP permite esta operação.
    await backup.createBackup();
    const password='Arti-'+randomBytes(12).toString('hex');
    const user=auth.recoverLocalAdmin(password);
    await dialog.showMessageBox(mainWindow,{type:'info',title:'Senha redefinida',message:'Anote sua nova senha antes de fechar.',detail:'Usuário: '+user.login+'\nNova senha: '+password+'\nApós entrar, altere a senha em Configurações > Usuários.',buttons:['Entendi'],noLink:true});
    await mainWindow.webContents.session.clearStorageData({storages:['localstorage']});
    await mainWindow.reload();
  }catch(error){await dialog.showMessageBox(mainWindow,{type:'error',title:'Recuperação não concluída',message:'Não foi possível concluir a recuperação.',detail:String(error?.message??error)});}
  finally{recovering=false;}
}

async function boot(){
  const dataDir=path.join(app.getPath('userData'),'data');
  runtime=createAlmoxarifadoDesktopRuntime({dataDir,host:'0.0.0.0',port:4173,commercialActivation:edition.commercialActivation===true});
  const address=await runtime.start();
  mainWindow=new BrowserWindow({width:1280,height:820,minWidth:960,minHeight:640,show:false,autoHideMenuBar:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'Acesso',submenu:[{label:'Esqueci minha senha / Recuperar administrador',click:()=>void recoverPassword()},{type:'separator'},{role:'quit',label:'Sair'}]}]));
  mainWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  mainWindow.once('ready-to-show',()=>{
    mainWindow.show();
    if(app.isPackaged)void promptForDesktopUpdate({
      currentVersion:app.getVersion(),
      commercialActivation:edition.commercialActivation===true,
      feedUrl:readUpdateFeedUrl({app}),
      destinationDir:path.join(app.getPath('temp'),'ArtiSys-Almoxarifado-Updates'),
      app,window:mainWindow,dialog,shell
    }).catch((error)=>console.warn('Update check failed:',error?.message));
  });
  await mainWindow.loadURL(`http://127.0.0.1:${address.port}/`);
}

app.whenReady().then(boot).catch((error)=>{console.error(error);app.quit();});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',(event)=>{
  if(shuttingDown||!runtime)return;
  event.preventDefault();
  shuttingDown=true;
  runtime.stop().catch((error)=>console.error(error)).finally(()=>app.quit());
});
