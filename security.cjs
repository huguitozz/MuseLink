const fs=require('node:fs'),c=require('node:crypto')
module.exports=function security({db,query,run,hash,key,owner}){
const dir=process.env.KEY_DIR||'/keys',master=dir+'/master',backup='login.weekly.enc'
fs.mkdirSync(dir,{recursive:true,mode:0o700})
db.exec(`CREATE TABLE IF NOT EXISTS access(name TEXT PRIMARY KEY,mode TEXT DEFAULT 'write',last INTEGER,secret TEXT);
CREATE TABLE IF NOT EXISTS leases(id INTEGER,who TEXT,until INTEGER,attempt INTEGER,PRIMARY KEY(id,who));
INSERT OR IGNORE INTO access(name) SELECT name FROM users;`)
if(!fs.existsSync(master)){
 if(fs.existsSync(backup)||query('SELECT 1 FROM access WHERE secret IS NOT NULL').length)throw Error('Missing master key')
 fs.writeFileSync(master,c.randomBytes(32),{mode:0o600,flag:'wx',flush:true})
}
const k=fs.readFileSync(master)
function seal(value,label){
 const iv=c.randomBytes(12),a=c.createCipheriv('aes-256-gcm',k,iv)
 a.setAAD(Buffer.from(label))
 return Buffer.concat([iv,a.update(value,'utf8'),a.final(),a.getAuthTag()]).toString('base64')
}
function open(s,label){
 const b=Buffer.from(s,'base64'),a=c.createDecipheriv('aes-256-gcm',k,b.subarray(0,12))
 a.setAAD(Buffer.from(label));a.setAuthTag(b.subarray(-16))
 return Buffer.concat([a.update(b.subarray(12,-16)),a.final()]).toString()
}
const adminFile='admin.txt'
for(const u of query('SELECT * FROM users')){
 const file=u.name==='!admin'?adminFile:u.name===owner?owner+'.txt':'claves/'+u.name+'.txt'
 if(!fs.existsSync(file))continue
 const s=fs.readFileSync(file,'utf8').trim()
 if(hash(s)!==u.token)continue
 run('UPDATE access SET secret=? WHERE name=?',seal(s,u.name),u.name)
}
function save(){
 const rows=query('SELECT name,token,secret,mode FROM users JOIN access USING(name) ORDER BY name')
 if(!rows.length||rows.length!==query('SELECT name FROM users').length)throw Error('Missing credential')
 for(const u of rows)if(u.secret&&hash(open(u.secret,u.name))!==u.token)throw Error('Verification failed')
 const raw=JSON.stringify({time:Date.now(),rows}),tmp=backup+'.tmp'
 fs.writeFileSync(tmp,seal(raw,'weekly'),{mode:0o600,flush:true})
 if(open(fs.readFileSync(tmp,'utf8'),'weekly')!==raw)throw Error('Backup failed')
 fs.renameSync(tmp,backup)
}
function weekly(){
 if(!fs.existsSync(backup)||Date.now()-fs.statSync(backup).mtimeMs>=604800000)save()
}
if(query("SELECT name FROM users").length)weekly()
for(const u of query('SELECT * FROM access WHERE secret IS NOT NULL')){
 const file=u.name==='!admin'?adminFile:u.name===owner?owner+'.txt':'claves/'+u.name+'.txt'
 if(fs.existsSync(file)&&fs.readFileSync(file,'utf8').trim()===open(u.secret,u.name))fs.unlinkSync(file)
}
setInterval(()=>{try{weekly();run('DELETE FROM leases WHERE until<?',Date.now()-86400000)}catch{console.error('Maintenance failed')}},3600000)
const failures=new Map()
function auth(req,me,path,n){
 const ip=req.headers['cf-connecting-ip']||req.socket.remoteAddress
 let bucket=failures.get(ip)
 if(!bucket||n>=bucket.end)bucket={end:n+60000,count:0}
 if(bucket.count>=12)return 429
 if(!me){
 if(failures.size>=4096)failures.delete(failures.keys().next().value)
 failures.set(ip,bucket)
 return ++bucket.count>12?429:401
 }
 if(me==='!admin'&&!['POST /users','POST /access','GET /access'].includes(path))return 403
 const a=query('SELECT * FROM access WHERE name=?',me)[0]
 if(!a||a.mode==='off'||(a.mode==='read'&&!path.startsWith('GET ')))return 403
 if(!a.last||n-a.last>60000)run('UPDATE access SET last=? WHERE name=?',n,me)
 return 0
}
function claim(items,me,n){
 return items.filter(({id})=>{
 const l=query('SELECT * FROM leases WHERE id=? AND who=?',id,me)[0]
 if(l&&l.until>n)return false
 const attempt=Math.min(5,(l?.attempt||0)+1)
 run('INSERT OR REPLACE INTO leases VALUES(?,?,?,?)',id,me,n+60000*2**attempt,attempt)
 return true
 })
}
return {auth,claim,seal,open,save}
}

