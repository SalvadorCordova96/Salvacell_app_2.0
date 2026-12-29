import { authorize } from '@/backend/http/auth';
export const runtime = 'nodejs';
export async function GET(request: Request) {
  const {response}=await authorize(request,'messaging.configure');
  if(response) return response;
  return Response.json({accountId:'migration-isolated',channel:'whatsapp',state:'disconnected',connectedPhone:null,lastEventAt:null,autoReplyBlocked:true,autoReplyControlProof:'Isolated runtime blocks all outbound requests.',transportMode:'unconfigured',pluginInstalled:null,missingCredentials:[],diagnostics:'Integraciones desactivadas en esta migración.',checkedAt:new Date().toISOString()});
}
