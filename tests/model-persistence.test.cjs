const assert=require('node:assert/strict'),test=require('node:test');
const {Model,ModelPersistence,DBConnection,DataBuilder}=require('../dist');
const {database}=require('./persistence-memory.cjs');
function fixture(t){
 const db=database();
 t.mock.method(DBConnection,'getDocumentStore',async()=>db);
 t.mock.method(DBConnection,'getIdAdapter',()=>({isValid:()=>true,normalize:v=>v,create:v=>v,equals:(a,b)=>a===b}));
 class Post extends Model{__table='posts';static __schema={primaryKeyPlain:true,fields:{name:{type:'string',required:true},image:{type:'string'}}};}
 const events=[];
 const stop=ModelPersistence.observe({matches:m=>m===Post,prepare:async c=>{events.push('prepare');c.after&&(c.after.image=c.after.image==='alias'?'file':c.after.image);},committed:async()=>events.push('commit')});
 t.after(stop);
 return {db,Post,events};
}
test('direct saves validate final transformed values, merge partial data, and deduplicate nested writes',async t=>{
 const {db,Post,events}=fixture(t);
 const row=await Object.assign(new Post(),{_id:'p',name:'name',image:'alias'}).save();
 assert.equal(row.image,'file');
 await Object.assign(new Post(),{_id:'p',name:'renamed'}).save();
 assert.equal(db.table('posts')[0].image,'file');
 await assert.rejects(row.update({name:null}),error=>error.status===422);
 const before=await ModelPersistence.load(Post,'p'),after={...before,name:'next'};
 const count=events.length;
 await ModelPersistence.run({model:Post,action:'save',before,after},async()=>Object.assign(new Post(),after).save());
 assert.deepEqual(events.slice(count),['prepare','commit']);
});
test('DataBuilder saveHandler keeps one operation after beforeSave and callback changes',async t=>{
 const {db,Post,events}=fixture(t);
 Post.__schema.beforeSave=async data=>{data.image='alias';};
 Post.__schema.saveHandler=async data=>{const row=await Object.assign(new Post(),data).save();return {id:row._id};};
 const builder=new DataBuilder().registerModelType('posts',Post);
 const req={body:{__builder_type:'posts',__builder_id:'new',data:{name:'hello'}}};
 const result=await builder.save(db,req);
 assert.equal(db.table('posts')[0].image,'file');
 assert.deepEqual(events,['prepare','commit']);
 assert.ok(result.data._id);
});
test('lifecycle rejection never runs write or committed observers',async t=>{
 const {Post}=fixture(t);let writes=0,commits=0;
 const stop=ModelPersistence.observe({matches:m=>m===Post,prepare:async()=>{throw Error('denied');},committed:async()=>{commits++;}});t.after(stop);
 await assert.rejects(ModelPersistence.run({model:Post,action:'save',before:null,after:{name:'valid'}},async()=>{writes++;}),/denied/);
 assert.equal(writes,0);assert.equal(commits,0);
});

test('DataBuilder updates compare persisted documents and validate after beforeSave/observer transformations',async t=>{
 const {db,Post,events}=fixture(t);db.table('posts').push({_id:'p',name:'before',image:'old',unrelated:42});
 Post.__schema.beforeSave=async data=>{data.image='alias';};
 const builder=new DataBuilder().registerModelType('posts',Post);
 await builder.save(db,{body:{__builder_type:'posts',__builder_id:'p',data:{name:'after'}}});
 assert.equal(db.table('posts')[0].image,'file');assert.equal(db.table('posts')[0].unrelated,42);
 assert.deepEqual(events,['prepare','commit']);
 builder.registerValidationType({key:'forbidden',validate:async()=> 'not allowed'});
 Post.__schema.fields.image.validations=['forbidden'];
 await assert.rejects(Object.assign(new Post(),{_id:'p',image:'new'}).save(),error=>error.status===422);
});
