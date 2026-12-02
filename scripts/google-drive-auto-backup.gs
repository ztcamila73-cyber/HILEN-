/** HILEN Drive. Reemplazar Código.gs únicamente en el proyecto Drive.
 * Mantiene las cuatro propiedades existentes. Opcional: HILEN_DRIVE_STATUS_AUTH_JSON
 * con la cuenta técnica de Firebase Auth autorizada SOLO en driveBackupStatus/UID.
 * No incluir credenciales en el código. Nunca escribe en users/UID/state.
 */
function hilen_drive_configuracion(){
 const p=PropertiesService.getScriptProperties(),url=(p.getProperty('HILEN_FIREBASE_DATABASE_URL')||'').replace(/\/+$/,''),uid=p.getProperty('HILEN_FIREBASE_USER_ID')||'',folderId=p.getProperty('HILEN_DRIVE_FOLDER_ID')||'',credential=JSON.parse(p.getProperty('HILEN_FIREBASE_SERVICE_ACCOUNT_JSON')||'{}');
 if(!/^https:\/\/[-a-z0-9.]+\.(firebaseio\.com|firebasedatabase\.app)$/.test(url)||!/^[A-Za-z0-9:_-]{5,160}$/.test(uid)||!/^[A-Za-z0-9_-]+$/.test(folderId)||credential.type!=='service_account'||!credential.private_key||!credential.client_email)throw Error('Revisa las cuatro propiedades privadas.');
 return {url,uid,folderId,credential};
}
function hilen_base64url(input) {
  return Utilities.base64EncodeWebSafe(input).replace(/=+$/, '');
}

function hilen_tokenFirebase(credential) {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('HILEN_FIREBASE_OAUTH_TOKEN');
  if (cached) return cached;
  var issuedAt = Math.floor(Date.now() / 1000);
  var header = hilen_base64url(JSON.stringify({alg:'RS256',typ:'JWT'}));
  var claims = hilen_base64url(JSON.stringify({
    iss:credential.client_email,
    scope:'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud:credential.token_uri || 'https://oauth2.googleapis.com/token',
    iat:issuedAt,
    exp:issuedAt+3600
  }));
  var assertionUnsigned = header + '.' + claims;
  var signature = Utilities.computeRsaSha256Signature(assertionUnsigned,credential.private_key);
  var assertion = assertionUnsigned + '.' + hilen_base64url(signature);
  var response = UrlFetchApp.fetch('https://oauth2.googleapis.com/token',{
    method:'post',
    payload:{grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion:assertion},
    muteHttpExceptions:true
  });
  if (response.getResponseCode() !== 200) {
    throw Error('Firebase rechazó la autorización de lectura. Revisa los permisos de la cuenta de servicio.');
  }
  var result = JSON.parse(response.getContentText());
  if (!result.access_token) throw Error('La autenticación de Firebase no devolvió un token.');
  cache.put('HILEN_FIREBASE_OAUTH_TOKEN',result.access_token,3300);
  return result.access_token;
}


var HILEN_STATUS_API_KEY = "AIzaSyBMKv1F6Y4Nz2s0NdddgnswadqCx7UEC7c";
function hilen_statusToken_() {
  var raw=PropertiesService.getScriptProperties().getProperty('HILEN_DRIVE_STATUS_AUTH_JSON');
  if(!raw)return '';
  var cfg;
  try{cfg=JSON.parse(raw)}catch(e){throw Error('Credencial de estado inválida.')}
  if(!cfg.email||!cfg.password)throw Error('Faltan los datos de la cuenta técnica de estado.');
  var cache=CacheService.getScriptCache(),cacheKey='HILEN_DRIVE_STATUS_ID_TOKEN';
  var cached=cache.get(cacheKey);
  if(cached)return cached;
  var r=UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+encodeURIComponent(HILEN_STATUS_API_KEY),{
    method:'post',contentType:'application/json',
    payload:JSON.stringify({email:cfg.email,password:cfg.password,returnSecureToken:true}),
    muteHttpExceptions:true
  });
  if(r.getResponseCode()!==200)throw Error('No se autorizó la cuenta técnica de estado.');
  var body=JSON.parse(r.getContentText());
  if(!body.idToken)throw Error('No se obtuvo un token de estado.');
  cache.put(cacheKey,body.idToken,2700);
  return body.idToken;
}

function hilen_drive_leerFirebase(cfg){
 const res=UrlFetchApp.fetch(cfg.url+'/users/'+encodeURIComponent(cfg.uid)+'/state.json',{headers:{Authorization:'Bearer '+hilen_tokenFirebase(cfg.credential)},muteHttpExceptions:true});
 if(res.getResponseCode()!==200)throw Error('Firebase: error de lectura HTTP '+res.getResponseCode());
 const state=JSON.parse(res.getContentText());
 if(!state||!Number.isSafeInteger(state.revision)||state.revision<0||!state.data||typeof state.data!=='object'||Array.isArray(state.data)||!Number.isInteger(state.data.version))throw Error('Estado Firebase no válido; no se escribió ningún archivo.');
 return state;
}
function hilen_drive_diagnostico(){
 const cfg=hilen_drive_configuracion(),state=hilen_drive_leerFirebase(cfg),folder=DriveApp.getFolderById(cfg.folderId);
 console.log('Firebase: conexión correcta. Revisión '+state.revision);
 console.log('Google Drive: acceso correcto. Carpeta '+folder.getName());
 console.log('Diagnóstico completado sin modificar archivos.');
}
function hilen_drive_guardarArchivo(folder,name,content){
 const files=folder.getFilesByName(name);
 if(files.hasNext()){const file=files.next();if(files.hasNext())throw Error('Nombre duplicado: '+name);file.setContent(content);return;}
 folder.createFile(Utilities.newBlob(content,'application/json',name));
}
function hilen_drive_limpiar_(folder,cfg,day){
 // Solo archivos automáticos diarios del mismo usuario; papelera, no borrado definitivo.
 const cutoff=new Date(day+'T12:00:00Z');cutoff.setUTCDate(cutoff.getUTCDate()-29);
 const first=Utilities.formatDate(cutoff,'UTC','yyyy-MM-dd'),files=folder.getFiles();let removed=0;
 while(files.hasNext()){
  const file=files.next(),m=/^HILEN_AUTO_(\d{4}-\d{2}-\d{2})\.json$/.exec(file.getName());
  if(!m||m[1]>=first||file.isTrashed())continue;
  let v;try{v=JSON.parse(file.getBlob().getDataAsString());}catch(e){continue;}
  if(v.app!=='HILEN'||v.backupVersion!==1||v.userId!==cfg.uid||!Number.isSafeInteger(v.sourceRevision)||!v.data)continue;
  file.setTrashed(true);removed++;
 }
 return removed;
}
function hilen_drive_publicar_(cfg,report){
 try{
  const token=hilen_statusToken_();if(!token){console.warn('Informe de HILEN pendiente: falta HILEN_DRIVE_STATUS_AUTH_JSON.');return false;}
  const res=UrlFetchApp.fetch(cfg.url+'/driveBackupStatus/'+encodeURIComponent(cfg.uid)+'.json?auth='+encodeURIComponent(token),{method:'put',contentType:'application/json',payload:JSON.stringify(report),muteHttpExceptions:true});
  if(res.getResponseCode()!==200){if([401,403].includes(res.getResponseCode()))CacheService.getScriptCache().remove('HILEN_DRIVE_STATUS_ID_TOKEN');console.warn('Informe no publicado: HTTP '+res.getResponseCode());return false;}
  console.log('Informe de Drive publicado en Firebase.');return true;
 }catch(e){console.warn('No se publicó el informe de estado. Revisa la autorización técnica.');return false;}
}
function hilen_drive_respaldo(){
 const lock=LockService.getScriptLock();if(!lock.tryLock(1000))return;
 const p=PropertiesService.getScriptProperties();let cfg,stage='configuration',state,report;
 try{
  cfg=hilen_drive_configuracion();stage='firebase_read';state=hilen_drive_leerFirebase(cfg);
  stage='drive_access';const folder=DriveApp.getFolderById(cfg.folderId),day=Utilities.formatDate(new Date(),'America/Bogota','yyyy-MM-dd');
  const revision=String(state.revision),last=p.getProperty('HILEN_DRIVE_LAST_REVISION'),lastDay=p.getProperty('HILEN_DRIVE_LAST_DAY');
  if(last!==null&&Number(last)>state.revision)throw Error('Revisión anterior al respaldo; revisar manualmente.');
  stage='drive_write';
  // Confirmar existencia de ambas copias antes de saltar una escritura.
  const daily='HILEN_AUTO_'+day+'.json',latest='HILEN_AUTO_ultimo_respaldo.json';
  if(last!==revision||lastDay!==day||!folder.getFilesByName(daily).hasNext()||!folder.getFilesByName(latest).hasNext()){
   const now=new Date().toISOString(),content=JSON.stringify({app:'HILEN',backupVersion:1,createdAt:now,userId:cfg.uid,sourceRevision:state.revision,data:state.data},null,2);
   hilen_drive_guardarArchivo(folder,daily,content);hilen_drive_guardarArchivo(folder,latest,content);
   p.setProperties({HILEN_DRIVE_LAST_REVISION:revision,HILEN_DRIVE_LAST_DAY:day,HILEN_DRIVE_LAST_SUCCESS:now});
   console.log('Respaldo confirmado. Revisión '+revision);
  }else console.log('Sin cambios. Respaldo existente confirmado.');
  stage='retention';
  // Limpiar una vez al día, después de confirmar la copia actual.
  if(p.getProperty('HILEN_DRIVE_LAST_CLEANUP')!==day){console.log('Copias automáticas antiguas enviadas a papelera: '+hilen_drive_limpiar_(folder,cfg,day));p.setProperty('HILEN_DRIVE_LAST_CLEANUP',day);}
  report={schema:1,state:'ok',lastAttemptAt:new Date().toISOString(),lastSuccessAt:p.getProperty('HILEN_DRIVE_LAST_SUCCESS')||'',sourceRevision:state.revision,frequencyMinutes:5,triggerInstalled:ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='hilen_drive_respaldo'),retentionDays:30,errorCode:''};
 }catch(e){
  report={schema:1,state:'error',lastAttemptAt:new Date().toISOString(),lastSuccessAt:p.getProperty('HILEN_DRIVE_LAST_SUCCESS')||'',sourceRevision:Number(p.getProperty('HILEN_DRIVE_LAST_REVISION')||0),frequencyMinutes:5,triggerInstalled:ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='hilen_drive_respaldo'),retentionDays:30,errorCode:stage};
  throw e;
 }finally{
  try{if(report){p.setProperty('HILEN_DRIVE_LAST_REPORT',JSON.stringify(report));if(cfg)hilen_drive_publicar_(cfg,report);}}finally{lock.releaseLock();}
 }
}
function hilen_drive_instalar(){
 hilen_drive_diagnostico();
 ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='hilen_drive_respaldo').forEach(t=>ScriptApp.deleteTrigger(t));
 ScriptApp.newTrigger('hilen_drive_respaldo').timeBased().everyMinutes(5).create();
 hilen_drive_respaldo();console.log('Activador instalado cada 5 minutos.');
}
