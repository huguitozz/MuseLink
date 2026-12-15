const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict'),c=require('node:crypto'),os=require('node:os')
const root=fs.mkdtempSync(os.tmpdir()+'/ml-test-'),env={...process.env,KEY_DIR:root+'/key',DATA_DIR:root,OWNER:'tester',RESERVE_MB:'1'}
const cli=(...args)=>cp.execFileSync(process.execPath,['server.cjs',...args],{env,encoding:'utf8'}).trim()
const child=cp.spawn(process.execPath,['server.cjs'],{env,stdio:'inherit'})
async function test(){
 const url='http://127.0.0.1:18763/'
 for(let i=0;i<60;i++){try{if((await fetch(url+'health')).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
 const html=await(await fetch(url+'files')).text()
 new Function(html.split('<script>')[1].split('</script>')[0])
 assert.ok(html.includes('const sha='))
 const a=cli('recover','!admin'),h=cli('recover','tester')
 async function call(k,p,j,s=200,headers={}){
 const r=await fetch(url+p,{method:j?'POST':'GET',headers:{Authorization:'Bearer '+k,...headers},body:Buffer.isBuffer(j)?j:JSON.stringify(j)})
 assert.equal(r.status,s,p)
 return s>=400?null:p==='files/download'?Buffer.from(await r.arrayBuffer()):r.json()
 }
 const f={name:'peer'},b=(await call(a,'users',f,201)).token
 await call(h,'friends',f);await call(b,'friends',{name:'tester'})
 const msg={to:'peer',text:'demo',ref:'x'}
 const {id}=await call(h,'send',msg,201)
 assert.equal((await call(h,'send',msg)).id,id)
 const poll=()=>call(b,'inbox',undefined,200,{'X-Delivery':'lease'})
 assert.equal((await poll()).length,1);assert.equal((await poll()).length,0)
 await call(b,'ack',{id});await call(b,'ack',{id})
 await call(a,'access',{...f,mode:'off'});await call(b,'me',undefined,403)
 await call(a,'access',{...f,mode:'read'});await call(b,'send',msg,403)
 await call(a,'access',{...f,mode:'write'})
 await call(b,'rules',{name:'tester',question:'hora',answer:'a las cinco'})
 await new Promise(resolve=>setTimeout(resolve,10))
 const q=await call(h,'send',{to:'peer',text:'hora',ref:'rule-check'},201)
 const receipt=await call(b,'ack',{id:q.id})
 assert.deepEqual(receipt,{ok:true,automatic:true,to:'tester',text:'a las cinco'})
 await call(b,'rules/delete',{all:true})
 assert.deepEqual(await call(b,'ack',{id:q.id}),receipt)
 assert.equal((await call(h,'inbox')).filter(x=>x.parent===q.id).length,1)
 const ids=[]
 for(let i=0;i<21;i++)ids.push((await call(h,'send',{to:'peer',text:'batch '+i,ref:'batch'+i},201)).id)
 const first=await poll(),second=await poll()
 assert.equal(first.length,20)
 assert.deepEqual([...first,...second].map(x=>x.id),ids)
 assert.deepEqual(await poll(),[])
 assert.equal((await call(b,'inbox')).length,20)
 for(const id of ids)await call(b,'ack',{id})
 const file=Buffer.alloc(10000008,65),sha=c.createHash('sha256').update(file).digest('hex')
 const u=await call(h,'files/start',{name:'demo.txt',to:'peer',size:file.length},201),hdr={'X-File-Id':u.id}
 await call(h,'files/chunk',file.subarray(0,u.chunk),200,{...hdr,'X-Offset':'0'})
 assert.equal((await call(h,'files/status',undefined,200,hdr)).offset,u.chunk)
 assert.equal((await call(h,'files/chunk',file.subarray(u.chunk),201,{...hdr,'X-Offset':String(u.chunk),'X-SHA256':sha})).sha256,sha)
 assert.ok(file.subarray(5,11).equals(await call(b,'files/download',undefined,206,{...hdr,Range:'bytes=5-10'})))
 await call(h,'files/delete',{},200,hdr)
 const copy=root+'/login.weekly.enc'
 fs.utimesSync(copy,0,0);assert.ok(cli('recover','peer')===b)
 assert.ok(!fs.readFileSync(copy,'utf8').includes(b))
 env.DATA_DIR=root+'/restored';fs.mkdirSync(env.DATA_DIR);fs.copyFileSync(copy,env.DATA_DIR+'/login.weekly.enc')
 cli('restore');assert.ok(cli('recover','peer')===b)
 console.log('PASS delivery, access, files, weekly rotation, restore')
}
test().finally(()=>{child.kill();fs.rmSync(root,{recursive:true,force:true})})