import { getAiQuotaSnapshot } from '../ai/key-pool.service.js';

export async function estimatePdfProcessing({ totalPages, passes = 3, slowMode = false, model }) {
 const pages=Number(totalPages), passCount=Number(passes);
 if(!Number.isSafeInteger(pages)||pages<1||pages>100000)throw Object.assign(new Error('totalPages must be an integer from 1 to 100000'),{status:400});
 if(!Number.isSafeInteger(passCount)||passCount<1||passCount>10)throw Object.assign(new Error('passes must be an integer from 1 to 10'),{status:400});
 const batchCount=Math.ceil(pages/8),estimatedCalls=batchCount*passCount;
 const pool=await getAiQuotaSnapshot(model);
 const dailyCapacity=pool.remainingDailyQuota;
 const callsPerMinute=Math.max(1,pool.healthyKeys*pool.requestsPerMinutePerKey);
 const baseMinutes=estimatedCalls/callsPerMinute;
 const slowModeMinutes=slowMode?estimatedCalls*0.35:0;
 const requiresMultiDay=estimatedCalls>dailyCapacity;
 const daysRequired=dailyCapacity>0?Math.ceil(estimatedCalls/dailyCapacity):null;
 const estimatedMinutes=Math.ceil(baseMinutes+slowModeMinutes+(pool.healthyKeys?0:Math.max(0,(Date.parse(pool.nextKeyAvailableAt)-Date.now())/60000)));
 return {totalPages:pages,batchSize:8,batchCount,passes:passCount,estimatedCalls,healthyKeys:pool.healthyKeys,
  coolingKeys:pool.coolingKeys,disabledKeys:pool.disabledKeys,dailyCapacity,remainingDailyQuota:dailyCapacity,
  nextQuotaReset:pool.nextQuotaReset,nextKeyAvailableAt:pool.nextKeyAvailableAt,estimatedMinutes,
  requiresMultiDay,recommendedSlowMode:Boolean(slowMode||requiresMultiDay||pool.healthyKeys<=1),
  slowMode:Boolean(slowMode),estimatedDays:requiresMultiDay?daysRequired:null,model:pool.model,
  note:'Estimate uses configured per-model key-pool limits and remaining daily quota; provider-side limits may differ.'};
}
