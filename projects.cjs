const {randomUUID}=require('node:crypto')

const contentActions=new Set(['message','assign','progress','complete','question','answer','blocked','artifact'])
const membershipActions=new Set(['accept','reject','leave','remove','close'])
const hour=60*60*1000
const retention=30*24*hour
const validReference=ref=>typeof ref==='string'&&ref.trim().length>0&&ref.length<=100
const validId=id=>Number.isSafeInteger(id)&&id>0

module.exports=function projects({db,query,run,mutual}){
 db.exec(`
   CREATE TABLE IF NOT EXISTS projects(
     id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, title TEXT NOT NULL,
     ref TEXT NOT NULL, created INTEGER NOT NULL, closed INTEGER,
     UNIQUE(owner,ref)
   );
   CREATE TABLE IF NOT EXISTS project_members(
     project_id INTEGER NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
     PRIMARY KEY(project_id,name)
   );
   CREATE INDEX IF NOT EXISTS project_members_by_name ON project_members(name,status,project_id);
   CREATE TABLE IF NOT EXISTS project_events(
     id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, actor TEXT NOT NULL,
     ref TEXT NOT NULL, action TEXT NOT NULL, text TEXT NOT NULL, target TEXT, file_id TEXT,
     created INTEGER NOT NULL, UNIQUE(project_id,actor,ref)
   );
   CREATE INDEX IF NOT EXISTS project_events_by_project ON project_events(project_id,id);
   CREATE INDEX IF NOT EXISTS project_events_by_actor ON project_events(actor,created);
   CREATE INDEX IF NOT EXISTS project_events_by_file ON project_events(file_id);
   CREATE TRIGGER IF NOT EXISTS project_revoke_friend AFTER DELETE ON friends BEGIN
     UPDATE project_members SET status='removed'
       WHERE ((name=OLD.a AND project_id IN (SELECT id FROM projects WHERE owner=OLD.b))
          OR (name=OLD.b AND project_id IN (SELECT id FROM projects WHERE owner=OLD.a)))
         AND status IN ('active','pending');
     UPDATE msgs SET expiry=0 WHERE kind='project' AND seen IS NULL AND expiry>0
       AND EXISTS (
         SELECT 1 FROM project_members member JOIN projects p ON p.id=member.project_id
         WHERE member.project_id=CASE WHEN json_valid(msgs.body) THEN json_extract(msgs.body,'$.project_id') END
           AND member.name=msgs.recipient AND member.status='removed'
           AND ((member.name=OLD.a AND p.owner=OLD.b) OR (member.name=OLD.b AND p.owner=OLD.a))
       );
   END;
 `)
 const members=id=>query('SELECT name,status FROM project_members WHERE project_id=? ORDER BY name',id)
 const project=id=>query('SELECT * FROM projects WHERE id=?',id)[0]
 function atomic(write){
   db.exec('BEGIN IMMEDIATE')
   try{
     const result=write()
     db.exec('COMMIT')
     return result
   }catch(error){
     db.exec('ROLLBACK')
     throw error
   }
 }
 function notify({id,eventId,action,actor,recipients,now}){
   const body=JSON.stringify({project_id:id,event_id:eventId,action})
   for(const recipient of recipients){
     run(`INSERT INTO msgs(sender,recipient,body,due,created,ref,kind,event,expiry)
       VALUES(?,?,?,?,?,?,'project',?,?)`,actor,recipient,body,now,now,'project:'+randomUUID(),action,now+retention)
   }
 }
 function create({me,input,now,send,bad}){
   const {title,members:invitees,ref}=input
   if(typeof title!=='string'||!title.trim()||title.length>120||!validReference(ref)||
      !Array.isArray(invitees)||invitees.length<1||invitees.length>7||
      invitees.some(name=>typeof name!=='string'||name===me)||
      new Set(invitees).size!==invitees.length)return bad(400)
   const prior=query('SELECT id FROM projects WHERE owner=? AND ref=?',me,ref)[0]
   if(prior)return send(200,prior)
   if(invitees.some(name=>!mutual(me,name)))return bad(403)
   if(query('SELECT count(*) n FROM projects WHERE owner=? AND created>?',me,now-hour)[0].n>=10)return bad(429)
   const id=atomic(()=>{
     const id=run('INSERT INTO projects(owner,title,ref,created) VALUES(?,?,?,?)',me,title.trim(),ref,now).lastInsertRowid
     run("INSERT INTO project_members VALUES(?,?,'active')",id,me)
     for(const name of invitees)run("INSERT INTO project_members VALUES(?,?,'pending')",id,name)
     const eventId=run(`INSERT INTO project_events(project_id,actor,ref,action,text,created)
       VALUES(?,?,?,'create',?,?)`,id,me,ref,title.trim(),now).lastInsertRowid
     notify({id,eventId,action:'invite',actor:me,recipients:invitees,now})
     return id
   })
   return send(201,{id})
 }
 function thread({me,input,now,send,bad}){
   const {id,after=0}=input
   if(!validId(id)||!Number.isSafeInteger(after)||after<0)return bad(400)
   const current=project(id)
   const participants=current?members(id):[]
   if(!participants.some(member=>member.name===me&&member.status==='active'))return bad(403)
   const events=query(`SELECT e.id,e.actor,e.action,e.text,e.target AS "to",
      CASE WHEN f.mid IS NOT NULL AND f.expires>? THEN e.file_id END AS file_id,
      e.created FROM project_events e LEFT JOIN files f ON f.id=e.file_id
      WHERE e.project_id=? AND e.id>?
        AND (e.action!='reject' OR ?=1)
      ORDER BY e.id LIMIT 51`,now,id,after,Number(me===current.owner))
   const next=events.length>50?events[49].id:null
   return send(200,{id,title:current.title,owner:current.owner,closed:current.closed!==null,
     members:participants.filter(member=>member.status==='active'||me===current.owner),
     events:events.slice(0,50),next})
 }
 function event({me,input,now,send,bad}){
   const {id,action,text='',ref,to=null,file_id=null}=input
   if(!validId(id)||!validReference(ref)||typeof text!=='string'||text.length>2000||
      (!contentActions.has(action)&&!membershipActions.has(action))||
      (to!==null&&typeof to!=='string')||
      (file_id!==null&&action!=='artifact'))return bad(400)
   const current=project(id)
   const participants=current?members(id):[]
   const status=participants.find(member=>member.name===me)?.status
   const target=participants.find(member=>member.name===to)
   if(!status)return bad(403)
   const existing=query('SELECT id FROM project_events WHERE project_id=? AND actor=? AND ref=?',id,me,ref)[0]
   if(existing)return send(200,existing)
   if(current.closed!==null)return bad(409)
   if(action==='accept'||action==='reject'){
     if(status!=='pending')return bad(409)
     if(action==='accept'&&!mutual(me,current.owner))return bad(403)
   }else if(status!=='active')return bad(403)
   if(action==='close'||action==='remove'){
     if(current.owner!==me)return bad(403)
   }
   if(action==='leave'&&current.owner===me)return bad(409)
   if(action==='remove'&&(!target||target.name===me||!['active','pending'].includes(target.status)))return bad(409)
   if(contentActions.has(action)){
     if(action!=='artifact'&&!text.trim())return bad(400)
     if((action==='assign'||to!==null)&&target?.status!=='active')return bad(403)
     if(query(`SELECT count(*) n FROM project_events WHERE project_id=? AND
       action IN ('message','assign','progress','complete','question','answer','blocked','artifact')`,id)[0].n>=500||
       query('SELECT count(*) n FROM project_events WHERE actor=? AND created>?',me,now-hour)[0].n>=30)return bad(429)
   }
   if(action==='artifact'){
     if(typeof file_id!=='string'||!file_id)return bad(400)
     const file=query('SELECT peer FROM files WHERE id=? AND owner=? AND mid IS NOT NULL AND expires>?',file_id,me,now)[0]
     if(!file||!participants.some(member=>member.name===file.peer&&member.status==='active')||
        !mutual(me,file.peer))return bad(404)
   }
   const eventId=atomic(()=>{
     const nextStatus={accept:'active',reject:'rejected',leave:'left',remove:'removed'}[action]
     // Resolving an invitation also retires its notice, including a leased one.
     // Marking it seen preserves idempotent ACKs from clients already processing it.
     if(action==='accept'||action==='reject'||action==='close'){
       run(`UPDATE msgs SET seen=? WHERE kind='project' AND event='invite' AND seen IS NULL
         AND (recipient=? OR ?='close')
         AND CASE WHEN json_valid(body) THEN json_extract(body,'$.project_id') END=?`,now,me,action,id)
     }
     if(nextStatus){
       const member=action==='remove'?to:me
       run('UPDATE project_members SET status=? WHERE project_id=? AND name=?',nextStatus,id,member)
       if(nextStatus!=='active')run(`UPDATE msgs SET expiry=0 WHERE recipient=? AND kind='project'
         AND seen IS NULL AND CASE WHEN json_valid(body) THEN json_extract(body,'$.project_id') END=?`,member,id)
     }
     if(action==='close')run('UPDATE projects SET closed=? WHERE id=?',now,id)
     const eventId=run(`INSERT INTO project_events(project_id,actor,ref,action,text,target,file_id,created)
       VALUES(?,?,?,?,?,?,?,?)`,id,me,ref,action,text.trim(),to,file_id,now).lastInsertRowid
     const recipients=action==='reject'?[current.owner]:members(id).filter(member=>member.name!==me&&member.status==='active').map(member=>member.name)
     if(action==='remove')recipients.push(to)
     if(action==='close')recipients.push(...participants.filter(member=>member.status==='pending').map(member=>member.name))
     notify({id,eventId,action,actor:me,recipients,now})
     return eventId
   })
   return send(201,{id:eventId})
 }
 return context=>{
   const {path,me,input,send,bad}=context
   if(path==='GET /projects'){
     return send(200,query(`SELECT p.id,p.title,p.owner,p.created,p.closed,m.status
       FROM projects p JOIN project_members m ON m.project_id=p.id
       WHERE m.name=? AND (m.status='active' OR (m.status='pending' AND p.closed IS NULL))
       ORDER BY p.id DESC LIMIT 100`,me).map(row=>({...row,closed:row.closed!==null})))
   }
   if(!input||typeof input!=='object'||Array.isArray(input))return bad(400)
   if(path==='POST /projects/create')return create(context)
   if(path==='POST /projects/thread')return thread(context)
   if(path==='POST /projects/event')return event(context)
   return bad(404)
 }
}

module.exports.canDownload=(query,me,fileId)=>query(`
 SELECT 1 FROM project_events e
 JOIN project_members viewer ON viewer.project_id=e.project_id AND viewer.name=? AND viewer.status='active'
 JOIN project_members uploader ON uploader.project_id=e.project_id AND uploader.name=e.actor AND uploader.status='active'
 WHERE e.action='artifact' AND e.file_id=?
 LIMIT 1`,me,fileId).length>0
