module.exports=({db,query,run,fs,crypto,key,mutual,origin})=>{

async function checksum(path){
 const h=crypto.createHash('sha256')
 for await(const part of fs.createReadStream(path))h.update(part)
 return h.digest('hex')
}
function signature(name,b){
 const ext=name.split('.').pop().toLowerCase(),s=b.toString('latin1',0,512),hex=b.subarray(0,8).toString('hex')
 if(['txt','csv'].includes(ext))return !s.includes('\0')&&!s.startsWith('MZ')
 if(['docx','xlsx','pptx','odt','ods','odp'].includes(ext))return hex.startsWith('504b0304')
 if(['mp4','m4a','mov','heic'].includes(ext))return ['ftyp','moov','mdat','wide'].includes(s.slice(4,8))
 if(['mkv','webm'].includes(ext))return hex.startsWith('1a45dfa3')
 if(ext==='mp3')return s.startsWith('ID3')||(b[0]===255&&(b[1]&224)===224)
 if(['webp','wav'].includes(ext))return s.startsWith('RIFF')&&s.slice(8,12)===(ext==='wav'?'WAVE':'WEBP')
 return hex.startsWith(({png:'89504e470d0a1a0a',jpg:'ffd8ff',jpeg:'ffd8ff',pdf:'255044462d',gif:'47494638',ogg:'4f676753',flac:'664c6143'})[ext]||'invalid')
}
const reserve=Number(process.env.RESERVE_MB||15000)*1000000
const folder='adjuntos',MB=1000000,chunk=10*MB,life=48*3600000,busy=new Set()
fs.mkdirSync(folder,{recursive:true,mode:0o700})
db.exec('CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,owner TEXT,peer TEXT,name TEXT,size INTEGER,expires INTEGER,mid INTEGER)')
if(!query('pragma table_info(files)').some(c=>c.name==='digest'))db.exec('ALTER TABLE files ADD COLUMN digest TEXT')
const disk=id=>folder+'/'+id
function removeFile(f){
 if(busy.has(f.id))return
 fs.rmSync(disk(f.id),{force:true})
 run('DELETE FROM msgs WHERE id=? AND kind=?',f.mid,'file')
 run('DELETE FROM files WHERE id=?',f.id)
}
// An interrupted append may leave a partial chunk or all bytes without a
// committed message. Only complete, non-final chunks are safe to resume.
function recoverUploads(){
 for(const f of query('SELECT * FROM files WHERE mid IS NULL')){
   const path=disk(f.id)
   if(!fs.existsSync(path)){
     removeFile(f)
     continue
   }
   const length=fs.statSync(path).size
   const offset=Math.floor(Math.min(length,f.size-1)/chunk)*chunk
   if(offset!==length)fs.truncateSync(path,offset)
 }
}
function purge(){
 for(const f of query('SELECT * FROM files')){
 try{if(f.expires<=Date.now()||!mutual(f.owner,f.peer))removeFile(f)}catch{console.error('File cleanup failed')}
 }
}
purge()
recoverUploads()
setInterval(purge,60000)
async function filesAPI(req,res,me,path,send,bad){
 const n=Date.now(),headers=req.headers
 if(path==='POST /files/start'){
 let raw=''
 for await(const b of req){raw+=b;if(raw.length>2048)return bad(413)}
 const {to,name,size}=JSON.parse(raw)
 if(typeof to!=='string'||!mutual(me,to))return bad(403)
 if(typeof name!=='string'||name.length>120||!/^[-a-zA-Z0-9À-ÿ_ .()]+[.][a-zA-Z0-9]+$/.test(name))return bad()
 const ext=name.split('.').pop().toLowerCase()
 const limit=['mp4','mov','webm','mkv'].includes(ext)?500:['jpg','jpeg','png','webp','gif','heic'].includes(ext)?20:['pdf','docx','xlsx','pptx','odt','ods','odp','txt','csv','mp3','wav','ogg','m4a','flac'].includes(ext)?50:0
 if(!Number.isSafeInteger(size)||size<=0||size>limit*MB)return bad(413)
 const rows=query('SELECT * FROM files'),own=rows.filter(x=>x.owner===me)
 const sum=a=>a.reduce((s,x)=>s+x.size,0)
 if(own.length>=100||rows.length>=1000||sum(own)+size>2000*MB||sum(rows)+size>10000*MB||own.filter(f=>!f.mid).length>=5)return bad(429)
 const stat=fs.statfsSync(folder)
 if(stat.bavail*stat.bsize-sum(rows.filter(f=>!f.mid))-size<reserve)return bad(507)
 const id=key()
 run('INSERT INTO files(id,owner,peer,name,size,expires,mid) VALUES(?,?,?,?,?,?,NULL)',id,me,to,name,size,n+3600000)
 fs.writeFileSync(disk(id),'',{flag:'wx',mode:0o600})
 return send(201,{id,chunk})
 }
 const id=headers['x-file-id']
 if(!id)return bad()
 const f=query('SELECT * FROM files WHERE id=?',id)[0]
 if(f&&f.owner!==me&&f.peer!==me){
   if(path!=='GET /files/download'||!require('./projects.cjs').canDownload(query,me,id))return bad(404)
 }
 if(!f||f.expires<=n||!mutual(f.owner,f.peer))return bad(404)
 if(path==='GET /files/status')return send(200,{offset:fs.statSync(disk(id)).size,done:!!f.mid,size:f.size,sha256:f.digest,expires:f.expires})
 if(path==='GET /files/download'&&f.mid){
 const range=headers.range
 let start=0,end=f.size-1
 if(range){
 const m=/^bytes=(\d+)-(\d*)$/.exec(range)
 if(!m)return bad(416)
 start=Number(m[1]);end=m[2]?Math.min(+m[2],end):end
 if(start>end)return bad(416)
 }
 if(!f.digest){f.digest=await checksum(disk(id));run('UPDATE files SET digest=? WHERE id=?',f.digest,id)}
 res.setHeader('X-SHA256',f.digest)
 res.setHeader('Accept-Ranges','bytes')
 if(range)res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+f.size)
 res.writeHead(range?206:200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(f.name),'Content-Length':end-start+1,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'})
 return require('node:stream').pipeline(fs.createReadStream(disk(id),{start,end}),res,()=>{})
 }
 if(f.owner!==me||busy.has(id))return bad(403)
 if(path==='POST /files/delete'){removeFile(f);return send(200,{ok:true})}
 if(path!=='POST /files/chunk')return bad(404)
 if(f.mid)return send(200,{done:true,id:f.mid})
 const offset=Number(headers['x-offset']),len=Number(headers['content-length'])
 if(offset!==fs.statSync(disk(id)).size||len!==Math.min(chunk,f.size-offset)||len<=0)return bad(409)
 busy.add(id)
 try{
 const parts=[];let total=0
 for await(const b of req){total+=b.length;if(total>len)return bad(413);parts.push(b)}
 if(total!==len||Date.now()>=f.expires||!mutual(me,f.peer))return bad(409)
 const st=fs.statfsSync(folder)
 if(st.bavail*st.bsize-len<reserve)return bad(507)
 const done=offset+len===f.size
 if(done&&query('SELECT count(*) n FROM msgs WHERE sender=? AND kind<>\'project\' AND created>?',me,Date.now()-3600000)[0].n>=30)return bad(429)
 const buffer=Buffer.concat(parts)
 if(!offset&&!signature(f.name,buffer))return bad(415)
 fs.appendFileSync(disk(id),buffer)
 if(!done)return send(200,{offset:offset+len})
 const digest=await checksum(disk(id))
 if(headers['x-sha256']&&headers['x-sha256']!==digest){fs.truncateSync(disk(id),0);return bad(422)}
 if(!mutual(me,f.peer)||Date.now()>=f.expires)return bad(403)
 const now=Date.now(),exp=now+life
 const body='Archivo de @'+me+' · '+f.name+' ('+f.size+' bytes). Descarga antes de '+new Date(exp).toISOString()+' · ' +origin+'/files#'+id
 db.exec('BEGIN IMMEDIATE')
 try{
 const mid=run('INSERT INTO msgs(sender,recipient,body,due,created,ref,kind,expiry) VALUES(?,?,?,?,?,?,?,?)',me,f.peer,body,now,now,'file:'+id,'file',exp).lastInsertRowid
 run('UPDATE files SET mid=?,expires=?,digest=? WHERE id=?',mid,exp,digest,id)
 db.exec('COMMIT')
 return send(201,{done:true,id:mid,expires:exp,sha256:digest})
 }catch{db.exec('ROLLBACK');fs.truncateSync(disk(id),offset);return bad(500)}
 }finally{busy.delete(id)}
}

return filesAPI
}
