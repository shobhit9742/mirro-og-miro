import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {MongoClient,BSON} from 'mongodb';

const {MIRRO_SOURCE_URI,MIRRO_SOURCE_DB,MIRRO_TARGET_URI,MIRRO_TARGET_DB,MIRRO_BACKUP_DIRECTORY}=process.env;
if (![MIRRO_SOURCE_URI,MIRRO_SOURCE_DB,MIRRO_TARGET_URI,MIRRO_TARGET_DB,MIRRO_BACKUP_DIRECTORY].every(Boolean)) {
  throw new Error('Set both MongoDB URIs, both database names and MIRRO_BACKUP_DIRECTORY');
}
if (process.argv[2]!=='--source-writes-paused') throw new Error('Run only after pausing writes on the source');

const source=new MongoClient(MIRRO_SOURCE_URI);
const destination=new MongoClient(MIRRO_TARGET_URI);
const clusterHosts=({options})=>options.srvHost?[options.srvHost]:options.hosts.map(String);
const sourceHosts=clusterHosts(source);
if (clusterHosts(destination).some(host=>sourceHosts.includes(host))) {
  throw new Error('Use a separate destination cluster');
}
const backup=resolve(MIRRO_BACKUP_DIRECTORY);
const encode=value=>BSON.EJSON.stringify(value,{relaxed:false})+'\n';

try {
  await Promise.all([source.connect(),destination.connect()]);
  const from=source.db(MIRRO_SOURCE_DB), to=destination.db(MIRRO_TARGET_DB);
  const targets=await to.listCollections({type:'collection'},{nameOnly:true}).toArray();
  for (const {name} of targets) {
    if (await to.collection(name).findOne({}, {projection:{_id:1}})) {
      throw new Error('The destination already contains documents');
    }
  }
  await mkdir(backup,{mode:0o700});
  const collections=await from.listCollections({type:'collection'},{nameOnly:true}).toArray();
  const manifest=[];
  for (const [index,{name}] of collections.entries()) {
    const file=String(index+1).padStart(2,'0')+'.ejsonl';
    const stream=createWriteStream(join(backup,file),{flags:'wx',mode:0o600});
    const digest=createHash('sha256');
    let count=0;
    try {
      for await (const item of from.collection(name).find().sort({_id:1})) {
        const line=encode(item);
        digest.update(line);
        if (!stream.write(line)) await once(stream,'drain');
        count++;
      }
    } finally {
      stream.end();
      await once(stream,'finish');
    }
    manifest.push({name,file,count,sha256:digest.digest('hex')});
  }
  await writeFile(join(backup,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600});
  console.log('Source backup completed for',manifest.length,'collections.');

  const {createReadStream}=await import('node:fs');
  const {createInterface}=await import('node:readline');
  for (const entry of manifest) {
    const target=to.collection(entry.name);
    let batch=[];
    for await (const line of createInterface({input:createReadStream(join(backup,entry.file)),crlfDelay:Infinity})) {
      batch.push(BSON.EJSON.parse(line,{relaxed:false}));
      if (batch.length===100) { await target.insertMany(batch); batch=[]; }
    }
    if (batch.length) await target.insertMany(batch);
    const digest=createHash('sha256');
    let count=0;
    for await (const document of target.find().sort({_id:1})) {
      digest.update(encode(document));
      count++;
    }
    if (count!==entry.count || digest.digest('hex')!==entry.sha256) throw new Error('Copy verification failed for '+entry.name);
    console.log('Verified backups and copied documents for',entry.name,'('+count+').');
  }
} finally {
  await Promise.all([source.close(),destination.close()]);
}
