const { randomUUID } = require('node:crypto');
const clone = value => require('../dist').ModelPersistence.snapshot(value);
const parts = key => key.replace(/\[(\d+)\]/g,'.$1').split('.');
const get = (row,key) => parts(key).reduce((v,k)=>v?.[k],row);
const set = (row,key,value) => { const keys=parts(key),last=keys.pop(); for(const k of keys) row=row[k]??=(/^\d+$/.test(k)?[]:{}); row[last]=value; };
const unset=(row,key)=>{const keys=parts(key),last=keys.pop(); for(const k of keys)row=row?.[k]; if(row)delete row[last];};
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function matches(row, filter = {}) {
 return Object.entries(filter).every(([key,wanted]) => {
  if(key==='$or') return wanted.some(f=>matches(row,f));
  if(key==='$and') return wanted.every(f=>matches(row,f));
  const value = get(row,key);
  if(wanted && typeof wanted==='object' && !Array.isArray(wanted) && Object.keys(wanted).some(k=>k.startsWith('$'))) return Object.entries(wanted).every(([op,v])=> {
   const values=Array.isArray(value)?value:[value];
   if(op==='$in') return values.some(x=>v.some(y=>equal(x,y)));
   if(op==='$nin') return !values.some(x=>v.some(y=>equal(x,y)));
   if(op==='$exists') return (value!==undefined)===v;
   if(op==='$lt') return value<v;
   if(op==='$gt') return value>v;
   if(op==='$ne') return !equal(value,v);
   throw Error(op);
  });
  return Array.isArray(value) ? value.some(x=>equal(x,wanted)) : equal(value,wanted);
 });
}
function database() {
 const tables=new Map(), reads=new Map();
 const table=name=>{if(!tables.has(name))tables.set(name,[]);return tables.get(name);};
 const collection = name => {
  const rows=table(name);
  const read=()=>reads.set(name,(reads.get(name)||0)+1);
  const update=(row,changes,insert=false)=>{ for(const[k,v]of Object.entries(changes.$set||{}))set(row,k,clone(v)); for(const k of Object.keys(changes.$unset||{}))unset(row,k); if(insert)Object.assign(row,clone(changes.$setOnInsert||{}));};
  return {
   aggregate(stages) { return this.find(stages.find(stage=>stage.$match)?.$match || {}); },
   find(filter={}) {read(); let result=rows.filter(row=>matches(row,filter)); return {sort(sort){const k=Object.keys(sort)[0];result.sort((a,b)=>String(a[k]).localeCompare(String(b[k]))*sort[k]);return this;},skip(n){result=result.slice(n);return this;},limit(n){result=result.slice(0,n);return this;},async toArray(){return clone(result);}};},
   async findOne(filter){read();return clone(rows.find(row=>matches(row,filter))||null);},
   async countDocuments(filter){read();return rows.filter(row=>matches(row,filter)).length;},
   async insertOne(row){row=clone(row);row._id??=randomUUID();if(rows.some(r=>equal(r._id,row._id)))throw Object.assign(Error('duplicate'),{code:11000});rows.push(row);return {insertedId:row._id};},
   async updateOne(filter,changes,options={}){const row=rows.find(row=>matches(row,filter));if(row){update(row,changes);return {matchedCount:1,modifiedCount:1};}if(options.upsert){const row={...clone(filter)};update(row,changes,true);return this.insertOne(row);}return {matchedCount:0};},
   async updateMany(filter,changes){const found=rows.filter(row=>matches(row,filter));found.forEach(row=>update(row,changes));return {matchedCount:found.length};},
   async findOneAndUpdate(filter,changes){const row=rows.find(row=>matches(row,filter));if(!row)return null;update(row,changes);return clone(row);},
   async deleteOne(filter){const i=rows.findIndex(row=>matches(row,filter));if(i<0)return {deletedCount:0};rows.splice(i,1);return {deletedCount:1};},
   async deleteMany(filter){const found=rows.filter(row=>matches(row,filter));found.forEach(row=>rows.splice(rows.indexOf(row),1));return {deletedCount:found.length};},
  };
 };
 return {collection, tables, reads, table};
}
module.exports={database};
