type Permission=()=>Promise<{granted:boolean}>;

export async function allowRecording(check:Permission,request:Permission,stillHere:()=>boolean) {
 const permission=await check();
 if(!stillHere())return false;
 if(permission.granted)return true;
 const answer=await request();
 return answer.granted&&stillHere();
}
