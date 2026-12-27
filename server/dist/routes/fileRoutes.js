import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { resolvePrivateFilePath, verifySignedDocToken } from '../services/storageService.js';
export const fileRouter = Router();
fileRouter.get('/:filename', (req, res) => {
    const filename = req.params.filename;
    const exp = Number(req.query.exp);
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
    if (!verifySignedDocToken(filename, exp, sig)) {
        res.status(403).json({ error: 'Invalid or expired signed document URL.' });
        return;
    }
    const fullPath = resolvePrivateFilePath(filename);
    if (!fs.existsSync(fullPath)) {
        res.status(404).json({ error: 'Document not found.' });
        return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const mime = ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.png'
            ? 'image/png'
            : ext === '.jpg' || ext === '.jpeg'
                ? 'image/jpeg'
                : ext === '.pdf'
                    ? 'application/pdf'
                    : 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=60');
    fs.createReadStream(fullPath).pipe(res);
});
//# sourceMappingURL=fileRoutes.js.map