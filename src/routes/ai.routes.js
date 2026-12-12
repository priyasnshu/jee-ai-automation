import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireCsrf } from '../middleware/auth.js';
import { getAiHealth, listAiKeys, addAiKey, updateAiKey, deleteAiKey, testAiKey } from '../services/ai/key-pool.service.js';

const router = Router();
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Too many AI key-management requests.' }
});
router.use(requireAuth, limiter);
router.get('/health', (_req,res) => res.json(getAiHealth()));
router.get('/keys', (_req,res) => res.json({ keys:listAiKeys() }));
router.post('/keys', requireCsrf, (req,res,next) => {
  try {
    const key = req.body?.key ?? req.body?.api_key;
    const created = addAiKey({key,label:req.body?.label,project_label:req.body?.project_label});
    res.status(201).json({key:created});
  } catch(error) { next(error); }
});
router.post('/keys/:id/test', requireCsrf, async (req,res,next) => {
  try { res.json(await testAiKey(req.params.id,req.body?.model)); } catch(error) { next(error); }
});
router.patch('/keys/:id', requireCsrf, (req,res,next) => {
  try { res.json({key:updateAiKey(req.params.id,req.body)}); } catch(error) { next(error); }
});
router.delete('/keys/:id', requireCsrf, (req,res,next) => {
  try {
    if (!deleteAiKey(req.params.id)) return res.status(404).json({error:'not_found',message:'AI key not found.'});
    return res.status(204).end();
  } catch(error) { next(error); }
});
export default router;
