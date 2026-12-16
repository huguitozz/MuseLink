const assert = require('node:assert/strict');

module.exports = async function testProjects({call, a, h, b, u, hdr, outsider}) {
  const carol = (await call(a, 'users', {name:'carol'}, 201)).token;
  await call(h, 'friends', {name:'carol'});
  await call(carol, 'friends', {name:'tester'});

  const create = {title:'Shared presentation', members:['peer','carol'], ref:'project-create'};
  const {id} = await call(h, 'projects/create', create, 201);
  assert.ok(Number.isSafeInteger(id));
  assert.equal((await call(h, 'projects/create', create)).id, id);

  const update = (token, action, ref, fields = {}, status = 201) =>
    call(token, 'projects/event', {id, action, ref, ...fields}, status);
  const thread = (token, status = 200, after) => call(token, 'projects/thread', {id, after}, status);
  const notice = (item, action) =>
    item.type === 'project' && item.event === action && JSON.parse(item.body).project_id === id;
  const poll = token => call(token, 'inbox', undefined, 200, {'X-Delivery':'lease'});

  for (const token of [b, carol]) await thread(token, 403);
  await thread(outsider, 403);
  await update(outsider, 'accept', 'outside-accept', {}, 403);
  await call(carol, 'files/download', undefined, 404, hdr);

  const invite = (await poll(carol)).find(item => notice(item, 'invite'));
  assert.ok(invite);
  assert.equal((await poll(carol)).some(item => item.id === invite.id), false);
  assert.deepEqual(await call(carol, 'ack', {id:invite.id}), await call(carol, 'ack', {id:invite.id}));
  const peerInvite=(await call(b,'inbox')).find(item=>notice(item,'invite'));
  assert.ok(peerInvite);
  await update(b, 'accept', 'peer-accept');
  assert.equal((await call(b,'inbox')).some(item=>notice(item,'invite')),false);
  assert.deepEqual(await call(b,'ack',{id:peerInvite.id}),{ok:true});
  await update(h, 'message', 'setup-context', {text:'The meeting starts at nine'});
  assert.equal((await poll(carol)).some(item => notice(item, 'message')), false);
  await update(carol, 'accept', 'carol-accept');

  await update(h, 'assign', 'assign-slides', {to:'peer', text:'Create the slides'});
  await update(b, 'question', 'ask-layout', {to:'carol', text:'Which layout?'});
  const answer = {to:'peer', text:'Use the wide layout'};
  const answered = await update(carol, 'answer', 'layout-answer', answer);
  assert.deepEqual(await update(carol, 'answer', 'layout-answer', answer, 200), answered);
  await update(b, 'artifact', 'steal-demo-file', {file_id:u.id}, 404);
  await update(b, 'close', 'close-as-member', {}, 403);
  await update(h, 'artifact', 'add-demo-file', {file_id:u.id});
  const view = await thread(carol);
  assert.deepEqual(view.members.filter(member => member.status === 'active').map(member => member.name).sort(),
    ['carol','peer','tester']);
  assert.equal(view.events.filter(ev => ev.action === 'answer' && ev.text === answer.text).length, 1);
  assert.ok(view.events.some(ev => ev.action === 'artifact' && ev.file_id === u.id));
  const tail = await thread(carol, 200, view.events.at(-1).id);
  assert.deepEqual(tail.events, []);
  assert.deepEqual(await call(carol, 'files/download', undefined, 206, {...hdr,Range:'bytes=5-10'}),
    Buffer.alloc(6, 65));
  await call(outsider, 'files/download', undefined, 404, hdr);

  await update(carol, 'leave', 'carol-leave');
  await thread(carol, 403);
  await call(carol, 'files/download', undefined, 404, hdr);
  assert.deepEqual((await poll(carol)).filter(item => item.type === 'project' && JSON.parse(item.body).project_id === id), []);
  await update(h, 'close', 'close-project');
  assert.ok((await thread(b)).closed);
  await update(b, 'message', 'after-close', {text:'Late update'}, 409);

  const another = (await call(h,'projects/create',{...create,ref:'second-project'},201)).id;
  await update(b,'accept','join',{id:another});
  await update(carol,'reject','decline',{id:another,text:'Private reason'});
  assert.ok((await call(h,'projects/thread',{id:another})).events.some(e=>e.action==='reject'));
  assert.equal((await call(b,'projects/thread',{id:another})).events.some(e=>e.action==='reject'),false);
  assert.equal((await call(b,'inbox')).some(e=>e.type==='project'&&e.event==='reject'),false);
  const closedInvite=(await call(h,'projects/create',{title:'Cancelled',members:['carol'],ref:'closed-invite'},201)).id;
  const outstanding=(await poll(carol)).find(item=>item.type==='project'&&item.event==='invite'&&JSON.parse(item.body).project_id===closedInvite);
  assert.ok(outstanding);
  await update(h,'close','cancel-invitations',{id:closedInvite});
  assert.equal((await call(carol,'inbox')).some(item=>item.id===outstanding.id),false);
  assert.deepEqual(await call(carol,'ack',{id:outstanding.id}),{ok:true});
  await update(h,'remove','remove-member',{id:another,to:'peer'});
  await call(b,'projects/thread',{id:another},403);
  await call(h,'remove',{name:'peer'});
  await thread(b,403);
  await call(h,'friends',{name:'peer'});
  await call(b,'friends',{name:'tester'});
  await thread(b,403);
  console.log('PASS projects: membership, delivery, shared files, revocation and closure');
};
