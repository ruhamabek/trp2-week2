import test from "node:test";
import assert from "node:assert/strict";
import {policyReadArgs} from "../src/pipeline/discover.js";
test("policy_list uses policy_read's advertised argument and unwraps service responses",()=>{
 const pages=[{id:"allergens"},{id:"changes"}];
 const schema={required:["page_id"],properties:{page_id:{type:"string"}}};
 assert.deepEqual(policyReadArgs({data:{response:{pages}}},schema),[{page_id:"allergens"},{page_id:"changes"}]);
 assert.deepEqual(policyReadArgs({data:{pages}}, {required:["policy_id"]}),[{policy_id:"allergens"},{policy_id:"changes"}]);
 assert.throws(()=>policyReadArgs({pages},{required:["other"]}),/Unsupported/);
});
