const express = require('express');
const router = express.Router();
const PainRecord = require('./painModel');
const mongoose = require('mongoose');
const Doctor = require('./doctorModel');
const jwt = require('jsonwebtoken');
const protectDoctorRoute = require('./authMiddleware');

// ============================================================
// DB CONNECTION STATE CHECK
// ============================================================
function isDbConnected() {
    return mongoose.connection.readyState === 1;
}

// ============================================================
// PERPLEXITY AI PAIN ANALYSIS
// ============================================================
const PPLX_API_KEY = process.env.PPLX_API_KEY;
const PPLX_MODEL = 'sonar-pro';

router.post('/analyze-pain', async (req, res) => {
    const { bodyPart, anatomicalRegion, painLevel, painType, duration, notes } = req.body;

    const urgencyHint = painLevel >= 8 ? 'high' : painLevel >= 5 ? 'medium' : 'low';
    const painSeverityLabel = painLevel >= 8 ? 'severe' : painLevel >= 5 ? 'moderate' : 'mild';

    const prompt = `You are an experienced clinical medical assistant with deep knowledge in anatomy, pathology, and patient care. A patient presents with the following complaint:

Body Part: ${bodyPart}
Anatomical Region: ${anatomicalRegion}
Pain Level: ${painLevel}/10 (${painSeverityLabel})
Pain Type: ${painType}
Duration: ${duration || 'not specified'}
Additional Notes: ${notes || 'none'}

Based on this specific presentation, provide a thorough clinical analysis. Consider both common and serious differential diagnoses. Be specific to the exact body part, pain type, and severity described.

RESPOND ONLY with a single valid JSON object — no markdown fences, no extra text before or after:
{
  "summary": "2-3 sentence clinical overview specific to ${bodyPart} ${painType} pain at level ${painLevel}/10. Mention the most likely category of cause and what the patient should know.",
  "causes": [
    {
      "title": "Most likely specific diagnosis",
      "description": "3-4 sentences: explain the pathophysiology, why it causes pain specifically in ${bodyPart}, what makes it better or worse, and how it relates to the ${painType} pain type at level ${painLevel}.",
      "severity": "mild"
    },
    {
      "title": "Second most likely diagnosis",
      "description": "3-4 sentences with clinical detail specific to ${bodyPart} and ${painType} pain.",
      "severity": "moderate"
    },
    {
      "title": "Third diagnosis — include a serious red flag condition if pain level is 5 or above",
      "description": "3-4 sentences. If serious, explain clearly why it must not be missed and what to watch for.",
      "severity": "${urgencyHint === 'high' ? 'severe' : 'moderate'}"
    }
  ],
  "precautions": [
    {
      "icon": "🛌",
      "title": "Rest and Activity",
      "detail": "Specific positioning, activity restrictions, and rest advice for ${bodyPart} pain. Include which movements or activities to avoid."
    },
    {
      "icon": "💊",
      "title": "Medications",
      "detail": "Specific OTC medications suitable for ${painType} pain at this severity, with dosing guidance. Note if prescription medication may be needed."
    },
    {
      "icon": "🩺",
      "title": "When to See a Doctor",
      "detail": "List 4-5 specific red flag symptoms related to ${bodyPart} pain that require immediate or urgent medical attention."
    },
    {
      "icon": "🧊",
      "title": "Home Care",
      "detail": "Ice or heat therapy protocol, gentle stretches if appropriate, ergonomic tips, and lifestyle factors that can help relieve ${bodyPart} pain."
    }
  ],
  "urgency": "${urgencyHint}",
  "disclaimer": "This AI analysis is for informational purposes only and does not constitute medical advice. Always consult a qualified healthcare provider for diagnosis and treatment."
}`;

    try {
        const response = await fetch('https://api.perplexity.ai/chat/completions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PPLX_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: PPLX_MODEL,
                messages: [
                    {
                        role: 'system',
                        content: 'You are a clinical medical assistant with expertise in anatomy and differential diagnosis. Always respond with precise, evidence-based medical information in valid JSON format only. Never include text outside the JSON object.'
                    },
                    { role: 'user', content: prompt }
                ],
                temperature: 0.1,
                max_tokens: 1800,
            }),
        });

        if (!response.ok) {
            const errText = await response.text();
            console.error('Perplexity API error:', errText);
            return res.status(502).json({ success: false, error: 'AI service error', detail: errText });
        }

        const data = await response.json();
        const raw = data.choices?.[0]?.message?.content || '{}';

        // Strip markdown fences if model adds them
        const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();

        let analysis;
        try {
            analysis = JSON.parse(cleaned);
        } catch (parseErr) {
            console.error('JSON parse error. Raw excerpt:', cleaned.substring(0, 300));
            analysis = {
                summary: 'Analysis could not be parsed. Please try again.',
                causes: [],
                precautions: [],
                urgency: 'medium',
                disclaimer: 'Consult a licensed physician.'
            };
        }

        res.json({ success: true, data: analysis });
    } catch (err) {
        console.error('analyze-pain error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================
// PAIN RECORDS — offline-safe CRUD
// ============================================================

// GET all pain records
// GET all VERIFIED pain records (For main patient UI)
router.get('/pain', async (req, res) => {
    if (!isDbConnected()) {
        return res.json({ success: true, data: [], offline: true });
    }
    try {
        const records = await PainRecord.find({ status: { $in: ['VERIFIED', 'MODIFIED_VERIFIED'] } }).sort({ timestamp: -1 });
        res.json({ success: true, data: records });
    } catch (err) {
        res.json({ success: true, data: [], offline: true });
    }
});

// POST new pain record
router.post('/pain', async (req, res) => {
    if (!isDbConnected()) {
        return res.json({ success: true, data: req.body, offline: true });
    }
    try {
        const { meshName, anatomicalRegion, painLevel, painType, duration, notes } = req.body;
        const record = await PainRecord.findOneAndUpdate(
            { meshName },
            { meshName, anatomicalRegion, painLevel, painType, duration, notes, timestamp: Date.now() },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );
        res.json({ success: true, data: record });
    } catch (err) {
        res.json({ success: true, data: req.body, offline: true });
    }
});

// DELETE a pain record by id
router.delete('/pain/:id', async (req, res) => {
    if (!isDbConnected()) {
        return res.json({ success: true, message: 'Offline mode', offline: true });
    }
    try {
        await PainRecord.findByIdAndDelete(req.params.id);
        res.json({ success: true, message: 'Pain record deleted' });
    } catch (err) {
        res.json({ success: true, message: 'Offline mode', offline: true });
    }
});

// DELETE pain record by meshName
router.delete('/pain/mesh/:meshName', async (req, res) => {
    if (!isDbConnected()) {
        return res.json({ success: true, message: 'Offline mode', offline: true });
    }
    try {
        await PainRecord.deleteMany({ meshName: req.params.meshName });
        res.json({ success: true, message: 'Pain records for mesh deleted' });
    } catch (err) {
        res.json({ success: true, message: 'Offline mode', offline: true });
    }
});

// ============================================================
// DOCTOR AUTHENTICATION & VERIFICATION SYSTEM
// ============================================================

// POST /api/create-case (Main website posts here)
// Valid painType enum values from schema
const VALID_PAIN_TYPES = ['Acute', 'Chronic', 'Neuropathic', 'Referred', 'Visceral', 'Somatic', 'Other'];

router.post('/create-case', async (req, res) => {
    if (!isDbConnected()) {
        // Offline fallback: return a fake ID so frontend doesn't crash
        return res.json({ success: false, message: 'Offline mode', offline: true, data: { _id: 'offline-' + Date.now() } });
    }
    try {
        const { meshName, anatomicalRegion, painLevel, painType, duration, notes, aiAnalysis, riskLevel, suggestedStream, patientName, patientAge, patient, language } = req.body;

        // Clamp painLevel to 0–10 and map painType to valid enum value
        const safePainLevel = Math.min(10, Math.max(0, Number(painLevel) || 1));
        const safePainType = VALID_PAIN_TYPES.includes(painType) ? painType : 'Other';

        // Extract patient info from multiple possible formats
        const resolvedPatientName = patientName || patient?.name || 'Anonymous';
        const resolvedPatientAge = String(patientAge || patient?.age || 'N/A');

        // Server-side stream inference fallback
        let effectiveStream = suggestedStream || 'General';
        if (effectiveStream === 'General' || !effectiveStream) {
            const bp = (meshName || anatomicalRegion || '').toLowerCase();
            const analysisStr = typeof aiAnalysis === 'string' ? aiAnalysis.toLowerCase() : JSON.stringify(aiAnalysis || {}).toLowerCase();

            const ORTHO_KEYWORDS = ['knee', 'shoulder', 'bone', 'ankle', 'wrist', 'spine', 'elbow', 'hip', 'thigh', 'back', 'joint', 'మోకాలు', 'భుజం', 'ఎముక', 'వెన్నెముక', 'కీలు'];
            const NEURO_KEYWORDS = ['brain', 'head', 'nerve', 'neurology', 'skull', 'facial', 'మెదడు', 'తల', 'నరం'];
            const CARDIO_KEYWORDS = ['heart', 'chest', 'cardiology', 'vein', 'artery', 'blood', 'గుండె', 'ఛాతీ'];

            if (ORTHO_KEYWORDS.some(k => bp.includes(k) || analysisStr.includes(k))) effectiveStream = 'Orthopedic';
            else if (NEURO_KEYWORDS.some(k => bp.includes(k) || analysisStr.includes(k))) effectiveStream = 'Neurology';
            else if (CARDIO_KEYWORDS.some(k => bp.includes(k) || analysisStr.includes(k))) effectiveStream = 'Cardiology';
        }

        const record = new PainRecord({
            meshName: meshName || 'Unknown',
            anatomicalRegion: anatomicalRegion || 'Unknown',
            painLevel: safePainLevel,
            painType: safePainType,
            duration: duration || '0 days',
            notes: notes || '',
            aiAnalysis: aiAnalysis || {},
            riskLevel: riskLevel || 'Low',
            suggestedStream: effectiveStream,
            patientName: resolvedPatientName,
            patientAge: resolvedPatientAge,
            language: language || 'en',
            status: 'PENDING',
            timestamp: Date.now()
        });
        await record.save();
        res.json({ success: true, data: record });
    } catch (err) {
        console.error('create-case error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/send-to-doctor (Hackathon app posts here)
router.post('/send-to-doctor', async (req, res) => {
    if (!isDbConnected()) return res.json({ success: false, message: 'Offline mode', offline: true });
    try {
        const { patient, bodyPart, analysisRaw } = req.body;

        // Attempt to parse risk level and suggested stream from analysis raw
        let riskLevel = 'Low';
        let suggestedStream = 'General';
        try {
            // Strip any wrapping markdown code blocks from analysisRaw
            let cleanStr = analysisRaw.trim();
            if (cleanStr.startsWith('```json')) cleanStr = cleanStr.substring(7);
            else if (cleanStr.startsWith('```')) cleanStr = cleanStr.substring(3);
            if (cleanStr.endsWith('```')) cleanStr = cleanStr.substring(0, cleanStr.length - 3);

            const parsed = JSON.parse(cleanStr);
            if (parsed.riskLevel) riskLevel = parsed.riskLevel;

            // Basic guessing for stream based on body part
            const bpLower = (bodyPart || '').toLowerCase();
            if (bpLower.includes('bone') || bpLower.includes('skeleton')) suggestedStream = 'Orthopedic';
            else if (bpLower.includes('brain') || bpLower.includes('nerve')) suggestedStream = 'Neurology';
            else if (bpLower.includes('heart') || bpLower.includes('blood')) suggestedStream = 'Cardiology';

        } catch (e) {
            console.log("Could not extract riskLevel/stream from analysisRaw in send-to-doctor");
        }

        const notes = `Patient: ${patient?.name}, Age: ${patient?.age}, Gender: ${patient?.gender}, BP: ${patient?.bp}, Sugar: ${patient?.sugar}, HR: ${patient?.hr}`;

        const record = new PainRecord({
            meshName: bodyPart || 'Unknown',
            anatomicalRegion: bodyPart || 'Unknown',
            painLevel: 5, // Default placeholder
            painType: 'Patient Analysis Report',
            duration: 0,
            notes: notes,
            aiAnalysis: analysisRaw,
            riskLevel: riskLevel,
            suggestedStream: suggestedStream,
            patientName: patient?.name || 'Anonymous',
            patientAge: String(patient?.age || 'N/A'),
            language: req.body.language || 'en',
            status: 'PENDING',
            timestamp: Date.now()
        });
        await record.save();
        res.json({ success: true, id: record._id });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/doctor-requests (Hackathon doctor terminal polls here)
router.get('/doctor-requests', async (req, res) => {
    if (!isDbConnected()) return res.json([]);
    try {
        const records = await PainRecord.find({ status: 'PENDING' }).sort({ timestamp: -1 });

        // Map to format expected by app.js
        const mapped = records.map(r => {
            // Reconstruct patient object from notes if possible
            let patientName = 'Unknown';
            let patientAge = 'N/A';
            if (r.notes) {
                const nameMatch = r.notes.match(/Patient:\s*([^,]+)/);
                const ageMatch = r.notes.match(/Age:\s*([^,]+)/);
                if (nameMatch) patientName = nameMatch[1].trim();
                if (ageMatch) patientAge = ageMatch[1].trim();
            }

            return {
                id: r._id,
                status: r.status.toLowerCase(),
                bodyPart: r.meshName,
                analysisRaw: r.aiAnalysis,
                patient: {
                    name: patientName,
                    age: patientAge
                }
            };
        });
        res.json(mapped);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/doctor-approve (Hackathon doctor terminal posts here)
router.post('/doctor-approve', async (req, res) => {
    if (!isDbConnected()) return res.json({ success: false, message: 'Offline mode' });
    try {
        const { id, modifiedAnalysis, status } = req.body;
        console.log(`[DEBUG] Doctor Approve received for ID: ${id}, Status: ${status}`);

        let targetStatus = 'VERIFIED';
        if (status === 'modified') targetStatus = 'MODIFIED_VERIFIED';
        else if (status === 'rejected') targetStatus = 'REJECTED';

        // First, fetch the original record to know the patient's language preference
        const originalRecord = await PainRecord.findById(id);
        if (!originalRecord) {
            console.error(`[DEBUG] Record not found for ID: ${id}`);
            return res.status(404).json({ success: false, message: 'Record not found' });
        }

        let updateData = { status: targetStatus, verifiedAt: new Date(), verifiedByDoctor: true };

        if (modifiedAnalysis) {
            console.log(`[DEBUG] Modified Analysis provided: ${typeof modifiedAnalysis === 'string' ? modifiedAnalysis.substring(0, 50) + '...' : 'object'}`);
            let englishAnalysis;
            try {
                // If it's a string, try to parse it (app.js sends string from textarea)
                englishAnalysis = typeof modifiedAnalysis === 'string' ? JSON.parse(modifiedAnalysis) : modifiedAnalysis;
            } catch (e) {
                console.error(`[DEBUG] JSON Parse failed for modifiedAnalysis:`, e.message);
                englishAnalysis = modifiedAnalysis;
            }

            // Always treat the doctor's edits as the master English version
            updateData.analysis_en = englishAnalysis;

            // Re-translate to Telugu if that's the patient's preference
            const patientLang = originalRecord.language || 'en';
            if (patientLang === 'te') {
                console.log(`[DEBUG] Patient language is Telugu. Re-translating doctor's English edits...`);
                try {
                    const teluguAnalysis = await translateObject(englishAnalysis, 'te');
                    updateData.analysis_te = teluguAnalysis;
                    // Keep compatibility with existing aiAnalysis field
                    updateData.aiAnalysis = {
                        english: englishAnalysis,
                        localized: teluguAnalysis
                    };
                    console.log(`[DEBUG] Re-translation to Telugu successful.`);
                } catch (translateErr) {
                    console.error(`[DEBUG] Translation failed:`, translateErr.message);
                    updateData.analysis_te = englishAnalysis; // Fallback
                    updateData.aiAnalysis = englishAnalysis;
                }
            } else {
                updateData.aiAnalysis = englishAnalysis;
            }
        }

        const updated = await PainRecord.findByIdAndUpdate(id, updateData, { new: true });
        if (!updated) {
            console.error(`[DEBUG] Record not found for ID: ${id}`);
            return res.status(404).json({ success: false, message: 'Record not found' });
        }

        console.log(`[DEBUG] Record updated successfully. New status: ${updated.status}`);
        res.json({ success: true });
    } catch (err) {
        console.error(`[DEBUG] Doctor Approve Error:`, err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/patient-status/:caseId (Polling for Doctor Approval)
router.get('/patient-status/:caseId', async (req, res) => {
    if (!isDbConnected()) return res.json({ status: 'pending' });
    try {
        const record = await PainRecord.findById(req.params.caseId);
        if (!record) return res.status(404).json({ error: 'Case not found' });

        if (record.status === 'VERIFIED' || record.status === 'MODIFIED_VERIFIED') {
            // Return the localized (patient's language) version when it exists.
            let analysisForPatient;

            if (record.language === 'te' && record.analysis_te) {
                analysisForPatient = record.analysis_te;
            } else if (record.aiAnalysis && record.aiAnalysis.localized) {
                analysisForPatient = record.aiAnalysis.localized;
            } else {
                analysisForPatient = record.aiAnalysis.english || record.aiAnalysis;
            }

            res.json({
                status: record.status === 'VERIFIED' ? 'agreed' : 'modified',
                modifiedAnalysis: analysisForPatient,
                doctorNotes: record.doctorNotes,
                patientLanguage: record.language || 'en'
            });
        } else if (record.status === 'REJECTED') {
            res.json({ status: 'rejected' });
        } else {
            res.json({ status: 'pending' });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/doctor-login
router.post('/doctor-login', async (req, res) => {
    try {
        const { doctorId, password } = req.body;

        // Offline fallback for authentication since create-case also uses offline mode
        if (!isDbConnected()) {
            console.log('⚠️  Offline mode: Authenticating against default doctors list.');
            const defaultDoctors = [
                { doctorId: "ORTHO01", password: "Ortho@123", stream: "Orthopedic", active: true },
                { doctorId: "NEURO01", password: "Neuro@123", stream: "Neurology", active: true },
                { doctorId: "CARDIO01", password: "Cardio@123", stream: "Cardiology", active: true },
                { doctorId: "GEN01", password: "General@123", stream: "General", active: true }
            ];
            const doctor = defaultDoctors.find(d => d.doctorId === doctorId);
            if (!doctor) return res.status(401).json({ message: 'Invalid credentials' });
            if (doctor.password !== password) return res.status(401).json({ message: 'Invalid credentials' });

            const token = jwt.sign(
                { doctorId: doctor.doctorId, stream: doctor.stream },
                process.env.JWT_SECRET || 'super-secret-doctor-key-12345',
                { expiresIn: '8h' }
            );

            return res.json({
                doctorId: doctor.doctorId,
                stream: doctor.stream,
                token
            });
        }

        const doctor = await Doctor.findOne({ doctorId }).maxTimeMS(5000); // 5s timeout instead of hanging
        if (!doctor) return res.status(401).json({ message: 'Invalid credentials' });
        if (doctor.password !== password) return res.status(401).json({ message: 'Invalid credentials' });
        if (!doctor.active) return res.status(403).json({ message: 'Account is inactive' });

        const token = jwt.sign(
            { doctorId: doctor.doctorId, stream: doctor.stream },
            process.env.JWT_SECRET || 'super-secret-doctor-key-12345',
            { expiresIn: '8h' }
        );

        res.json({
            doctorId: doctor.doctorId,
            stream: doctor.stream,
            token
        });
    } catch (err) {
        console.error('Doctor login error:', err.message);
        res.status(500).json({ message: err.message });
    }
});

// PROTECTED DOCTOR ROUTES
router.get('/dashboard-stats', protectDoctorRoute, async (req, res) => {
    try {
        const stream = req.doctor.stream;
        const streamRegex = new RegExp(`^${stream}$`, 'i');
        const totalPending = await PainRecord.countDocuments({ status: 'PENDING', suggestedStream: streamRegex });

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const verifiedToday = await PainRecord.countDocuments({
            status: { $in: ['VERIFIED', 'MODIFIED_VERIFIED'] },
            suggestedStream: streamRegex,
            verifiedAt: { $gte: today }
        });

        const modifiedCases = await PainRecord.countDocuments({ status: 'MODIFIED_VERIFIED', suggestedStream: streamRegex });
        const records = await PainRecord.find({ suggestedStream: streamRegex }).sort({ timestamp: -1 }).limit(10);

        // Map records to include parsed patient data
        const recentActivity = records.map(r => {
            let patientName = r.patientName;
            let patientAge = r.patientAge;

            // If fields are missing or placeholders, try parsing from notes as fallback
            if (r.notes && (!patientName || patientName === 'Anonymous' || !patientAge || patientAge === 'N/A' || patientAge === 'Unknown')) {
                const nameMatch = r.notes.match(/Patient:\s*([^,]+)/);
                const ageMatch = r.notes.match(/Age:\s*([^,]+)/);
                if (nameMatch && (!patientName || patientName === 'Anonymous')) patientName = nameMatch[1].trim();
                if (ageMatch && (!patientAge || patientAge === 'N/A' || patientAge === 'Unknown')) patientAge = ageMatch[1].trim();
            }

            patientName = patientName || 'Anonymous';
            patientAge = patientAge || 'N/A';
            return {
                ...r.toObject(),
                id: r._id,
                patientName,
                patientAge
            };
        });

        res.json({ totalPending, verifiedToday, modifiedCases, recentActivity });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

router.get('/cases', protectDoctorRoute, async (req, res) => {
    try {
        const stream = req.doctor.stream; // e.g. "Orthopedic"

        // Use a case-insensitive regex for the stream matching
        const streamRegex = new RegExp(`^${stream}$`, 'i');
        const records = await PainRecord.find({
            status: 'PENDING',
            suggestedStream: streamRegex
        }).sort({ timestamp: -1 });

        // Map records to include parsed patient data
        const cases = records.map(r => {
            let patientName = r.patientName;
            let patientAge = r.patientAge;

            // If fields are missing or placeholders, try parsing from notes as fallback
            if (r.notes && (!patientName || patientName === 'Anonymous' || !patientAge || patientAge === 'N/A' || patientAge === 'Unknown')) {
                const nameMatch = r.notes.match(/Patient:\s*([^,]+)/);
                const ageMatch = r.notes.match(/Age:\s*([^,]+)/);
                if (nameMatch && (!patientName || patientName === 'Anonymous')) patientName = nameMatch[1].trim();
                if (ageMatch && (!patientAge || patientAge === 'N/A' || patientAge === 'Unknown')) patientAge = ageMatch[1].trim();
            }

            patientName = patientName || 'Anonymous';
            patientAge = patientAge || 'N/A';
            return {
                ...r.toObject(),
                id: r._id,
                patientName,
                patientAge
            };
        });

        res.json(cases);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

router.get('/case/:caseId', protectDoctorRoute, async (req, res) => {
    try {
        const r = await PainRecord.findById(req.params.caseId);
        if (!r) return res.status(404).json({ message: 'Case not found' });

        // Parse patient data
        let patientName = r.patientName || 'Unknown';
        let patientAge = r.patientAge || 'N/A';
        if (r.notes && (!r.patientName || !r.patientAge)) {
            const nameMatch = r.notes.match(/Patient:\s*([^,]+)/);
            const ageMatch = r.notes.match(/Age:\s*([^,]+)/);
            if (nameMatch) patientName = nameMatch[1].trim();
            if (ageMatch) patientAge = ageMatch[1].trim();
        }

        const mappedCase = {
            ...r.toObject(),
            id: r._id,
            patientName,
            patientAge
        };

        res.json(mappedCase);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

router.post('/verify-case', protectDoctorRoute, async (req, res) => {
    try {
        const { caseId, updatedAnalysis, updatedStream, updatedRiskLevel, doctorNotes, status } = req.body;

        // Map Doctor Portal statuses (APPROVE, MODIFIED_VERIFIED, REJECTED)
        let targetStatus = status;
        if (status === 'APPROVE') targetStatus = 'VERIFIED';
        if (status === 'DRAFT') targetStatus = 'PENDING';

        const originalRecord = await PainRecord.findById(caseId);
        if (!originalRecord) return res.status(404).json({ message: 'Case not found' });

        let finalAnalysis = updatedAnalysis;

        // If the patient requested a localized language, ensure the doctor's edits (English) are translated back.
        if (originalRecord.language && originalRecord.language !== 'en') {
            const targetLang = originalRecord.language;

            // If updatedAnalysis is nested (contains 'english'), use that. Otherwise use the whole thing as English base.
            const englishBase = updatedAnalysis.english || updatedAnalysis;

            console.log(`[Verify-Case] Translating doctor edits into: ${targetLang}`);
            const localizedTranslated = await translateObject(englishBase, targetLang);

            finalAnalysis = {
                english: englishBase,
                localized: localizedTranslated
            };
        }

        const updated = await PainRecord.findByIdAndUpdate(caseId, {
            status: targetStatus,
            aiAnalysis: finalAnalysis,
            analysis_en: finalAnalysis.english || finalAnalysis,
            analysis_te: finalAnalysis.localized || (originalRecord.language === 'te' ? finalAnalysis.localized : null),
            suggestedStream: updatedStream,
            riskLevel: updatedRiskLevel,
            doctorNotes,
            verifiedByDoctor: true,
            verifiedBy: req.doctor.doctorId,
            verifiedAt: new Date()
        }, { new: true });

        res.json({ success: true, data: updated });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ============================================================
// GEMINI AI ENDPOINTS (Migrated from Hackathon)
// ============================================================

// Simple in-memory caches
const suggestionsCache = new Map();
const patientAnalysisCache = new Map();

async function callGeminiWithRetry(prompt, systemInstruction, responseMimeType = "application/json", retries = 3, delay = 3000) {
    // Corrected model name to gemini-2.5-flash
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`;

    // Merge system instruction into the prompt for better compatibility
    const fullPrompt = `${systemInstruction}\n\nSTRICT INSTRUCTION: Your response must be a valid JSON object only. Do not include markdown code blocks (like \`\`\`json) or any other text.\n\nPROMPT: ${prompt}`;

    for (let i = 0; i < retries; i++) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: fullPrompt }] }]
                })
            });

            if (response.ok) {
                return await response.json();
            }

            if (response.status === 429) {
                console.warn(`Gemini API 429 received. Quota exceeded. Retrying in ${delay}ms... (Attempt ${i + 1}/${retries})`);
                if (i === retries - 1) throw new Error('Gemini API Error: 429 - Quota exhausted after all retries.');
                await new Promise(resolve => setTimeout(resolve, delay));
                delay *= 2; // Exponential backoff
                continue;
            }

            const errText = await response.text();
            throw new Error(`Gemini API Error: ${response.status} - ${errText}`);
        } catch (error) {
            if (i === retries - 1) throw error;
            console.warn(`Gemini API error: ${error.message}. Retrying in ${delay}ms...`);
            await new Promise(resolve => setTimeout(resolve, delay));
            delay *= 2;
        }
    }
    throw new Error('Gemini API Error: Retry loop exhausted without completion.');
}

async function translateObject(obj, targetLanguage) {
    if (!obj || targetLanguage === 'en') return obj;

    const prompt = `Translate the following medical analysis JSON object into ${targetLanguage}. 
Maintain the exact same JSON structure. Translation must be accurate and medical.
Keep the keys in English as they are.
Object: ${JSON.stringify(obj)}

STRICT INSTRUCTION: Return ONLY the translated JSON object. No markdown, no extra text.`;

    try {
        const data = await callGeminiWithRetry(prompt, `You are a professional medical translator into ${targetLanguage}.`);
        const resultText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';

        // Strip markdown fences
        let cleanStr = resultText.replace(/```json/gi, '').replace(/```/gi, '').trim();
        const jsonMatch = cleanStr.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            return JSON.parse(jsonMatch[0]);
        }
        return obj; // Fallback to original
    } catch (e) {
        console.error("Translation failed:", e);
        return obj;
    }
}

router.post('/analyze-patient', async (req, res) => {
    try {
        const { age, gender, bp, sugar, bodyPart, intensity, duration, activity, swelling, symptoms, injury } = req.body;

        // Check cache first
        const cacheKey = JSON.stringify({ age, gender, bodyPart, intensity, duration, symptoms });
        if (patientAnalysisCache.has(cacheKey)) {
            console.log('Serving patient analysis from cache.');
            return res.json({ result: patientAnalysisCache.get(cacheKey) });
        }

        const prompt = `Medical assessment for localized pain.
Patient Details:
- Age: ${age}
- Gender: ${gender}
- Blood Pressure: ${bp || 'Not provided'}
- Sugar Level: ${sugar || 'Not provided'}

Pain Details:
- Location: ${bodyPart}
- Intensity: ${intensity}
- Duration: ${duration} days
- Trigger Activity: ${activity}
- Swelling: ${swelling}
- Other Symptoms: ${symptoms || 'None'}
- Previous Injury: ${injury}
- Requested Language: ${req.body.language || 'English'}

IMPORTANT: If the requested language is NOT English, you MUST return a JSON object with TWO top-level keys: "english" and "localized".
Both keys must contain identical structured medical reports, one in English and one in the requested language.
If the requested language IS English, just return the report object directly.

Each report object MUST use these exact keys:
{
  "typesOfPain": ["type 1", "type 2"],
  "possibleDiseases": ["disease 1", "disease 2"],
  "causes": ["cause 1", "cause 2"],
  "riskLevel": "Low/Medium/High/Critical",
  "homeRemedies": ["remedy 1", "remedy 2"],
  "foodGuidance": ["tip 1", "tip 2"],
  "medicineGuidance": ["guideline 1", "guideline 2"],
  "doctorConsultation": ["rule 1", "rule 2"],
  "preventionTips": ["tip 1", "tip 2"],
  "emergencyWarningSigns": ["sign 1", "sign 2"]
}
`;

        try {
            const data = await callGeminiWithRetry(prompt, 'You are an advanced AI medical assistant providing localized pain assessment.');
            const resultText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';

            let finalResult = resultText;
            try {
                // Strip markdown code blocks if present
                let cleanStr = resultText.replace(/```json/gi, '').replace(/```/gi, '').trim();
                const jsonMatch = cleanStr.match(/\{[\s\S]*\}/);
                if (jsonMatch) {
                    finalResult = JSON.parse(jsonMatch[0]);
                } else {
                    finalResult = { raw: resultText };
                }
            } catch (e) {
                console.error("JSON parse error in analyze-patient:", e);
                finalResult = { raw: resultText };
            }

            res.json({ result: finalResult });
        } catch (geminiError) {
            console.error('Gemini API exhausted or failed. Using medical fallback for patient analysis.', geminiError.message);

            // Comprehensive medical fallback for localized pain
            const fallback = {
                typesOfPain: ["Somatic localized pain", "Musculoskeletal tension"],
                possibleDiseases: ["Muscle strain", "Minor inflammation", "Local tissue fatigue"],
                causes: ["Overuse or repetitive motion", "Postural stress", "Minor physical impact"],
                riskLevel: intensity === 'High' ? "Moderate" : "Low",
                homeRemedies: ["Rest the affected area", "Apply ice pack for 15 mins", "Gentle range-of-motion stretching"],
                foodGuidance: ["Stay hydrated (8+ glasses of water)", "Increase magnesium-rich foods (spinach, nuts)", "Vitamin C for tissue repair"],
                medicineGuidance: ["Consider OTC Ibuprofen or Paracetamol for pain", "Topical pain relief creams", "Consult pharmacist for dosage"],
                doctorConsultation: ["If pain persists for more than 72 hours", "If you develop fever or redness", "If mobility is severely restricted"],
                preventionTips: ["Regular stretching before activity", "Improve ergonomic setup", "Avoid lifting heavy objects temporarily"],
                emergencyWarningSigns: ["Sudden numbness or tingling", "Loss of bladder/bowel control", "Severe, worsening localized swelling"]
            };

            res.json({ result: fallback });
        }
    } catch (error) {
        console.error('Error in analyze-patient:', error);
        res.status(500).json({ error: 'Failed to analyze patient data.' });
    }
});

router.post('/analyze-doctor', async (req, res) => {
    try {
        const { theme, partName, description } = req.body;

        const prompt = `Medical explanation for anatomy structure.
System: ${theme}
Structure: ${partName}
Doctor Question/Description: ${description}

Please provide a structured response, preferably as valid JSON with the following keys:
{
  "anatomyDescription": "Detailed anatomy description",
  "function": "Function of the structure",
  "commonDisorders": ["disorder 1", "disorder 2"],
  "symptoms": ["symptom 1", "symptom 2"],
  "clinicalRelevance": "Clinical relevance explanation",
  "diagnosticMethods": ["method 1", "method 2"]
}`;
        const data = await callGeminiWithRetry(prompt, 'You are an advanced AI medical assistant providing anatomical analysis to doctors.');
        const resultText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';

        let finalResult = resultText;
        try {
            const jsonMatch = resultText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                finalResult = JSON.parse(jsonMatch[0]);
            } else {
                finalResult = { raw: resultText };
            }
        } catch (e) {
            console.error("JSON parse error in analyze-doctor:", e);
            finalResult = { raw: resultText };
        }

        res.json({ result: finalResult });
    } catch (error) {
        console.error('Error in analyze-doctor endpoint:', error);
        res.status(500).json({ error: 'Failed to analyze doctor data.', details: error.message });
    }
});

router.post('/health-suggestions', async (req, res) => {
    try {
        const { age, gender, bp, sugar, hr } = req.body;

        const prompt = `Analyze the patient's condition based on the following vitals:
- Age: ${age}, Gender: ${gender}
- Blood Pressure (BP): ${bp || 'Unknown'}
- Sugar Level: ${sugar || 'Unknown'}
- Heart Rate (HR): ${hr || 'Unknown'}

STRICT INSTRUCTION: You MUST return exactly 5 health suggestions/insights based specifically on these inputs (BP, Sugar, Heart Rate). Do not return more or fewer than 5 insights.
Provide the output strictly as a valid JSON array of exactly 5 strings:
["Point 1", "Point 2", "Point 3", "Point 4", "Point 5"]`;

        // Check cache first
        const cacheKey = JSON.stringify({ age, gender, bp, sugar, hr });
        if (suggestionsCache.has(cacheKey)) {
            console.log('Serving health suggestions from cache.');
            return res.json({ result: suggestionsCache.get(cacheKey) });
        }

        try {
            const data = await callGeminiWithRetry(prompt, 'You are a concise, helpful virtual health assistant.');
            const resultText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';

            let finalResult = resultText;
            try {
                let cleanStr = resultText.replace(/```json/gi, '').replace(/```/gi, '').trim();
                const jsonMatch = cleanStr.match(/\[[\s\S]*\]/);
                if (jsonMatch) {
                    finalResult = JSON.parse(jsonMatch[0]);
                } else {
                    finalResult = resultText;
                }
            } catch (e) {
                console.error("JSON parse error in health-suggestions:", e);
                finalResult = resultText;
            }

            res.json({ result: finalResult });
        } catch (geminiError) {
            console.error('Gemini API exhausted or failed. Using fallback health suggestions.', geminiError.message);

            // Hardcoded medical fallbacks based on vitals range
            let fallback = [
                "Monitor your vitals daily and keep a detailed log for your physician.",
                "Ensure balanced hydration (approx. 2-3 liters of water per day).",
                "Maintain a consistent sleep schedule to support hormonal balance.",
                "Incorporate 30 minutes of light physical activity like walking.",
                "Limit sodium intake and processed foods to support heart health."
            ];

            // Specific vitals-based adjustments
            if (bp && (parseInt(bp.split('/')[0]) > 140)) {
                fallback[0] = "Prioritize stress management and low-sodium diet due to elevated BP.";
            }
            if (sugar && parseInt(sugar) > 140) {
                fallback[1] = "Reduce refined sugar and simple carbohydrate intake.";
            }
            if (hr && parseInt(hr) > 100) {
                fallback[3] = "Practice deep breathing exercises to help regulate heart rate.";
            }

            res.json({ result: fallback });
        }
    } catch (error) {
        console.error('Error in health-suggestions:', error);
        res.status(500).json({ error: 'Failed to fetch suggestions.', details: error.message });
    }
});

// POST /api/analyze-doctor-pain
// Used by the Doctor login section's "Pain Analysis" modal (submitDoctorPainAnalysis in app.js)
router.post('/analyze-doctor-pain', async (req, res) => {
    try {
        const { meshName, anatomicalRegion, painLevel, painType, duration, notes, severity, additionalSymptoms } = req.body;

        const intensity = severity || painLevel || 'Normal';

        const prompt = `Medical assessment for localized pain (Doctor simulation mode).
Pain Details:
- Body Part / Mesh: ${meshName || anatomicalRegion || 'Unknown'}
- Anatomical Region: ${anatomicalRegion || meshName || 'Unknown'}
- Pain Intensity: ${intensity}
- Pain Type: ${painType || 'Somatic'}
- Duration: ${duration || 'Not specified'}
- Notes: ${notes || 'None'}
- Additional Symptoms: ${additionalSymptoms || 'None'}

STRICT INSTRUCTION: Return ONLY a valid JSON object with these exact keys (no markdown, no extra text):
{
  "typesOfPain": ["type 1", "type 2"],
  "possibleDiseases": ["disease 1", "disease 2"],
  "causes": ["cause 1", "cause 2"],
  "riskLevel": "Low/Medium/High/Critical",
  "homeRemedies": ["remedy 1", "remedy 2"],
  "foodGuidance": ["tip 1", "tip 2"],
  "medicineGuidance": ["guideline 1", "guideline 2"],
  "doctorConsultation": ["rule 1", "rule 2"],
  "preventionTips": ["tip 1", "tip 2"],
  "emergencyWarningSigns": ["sign 1", "sign 2"]
}`;

        try {
            const data = await callGeminiWithRetry(prompt, 'You are an advanced AI medical assistant providing pain assessment for doctor simulation purposes.');
            const resultText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';

            let finalResult = resultText;
            try {
                let cleanStr = resultText.replace(/```json/gi, '').replace(/```/gi, '').trim();
                const jsonMatch = cleanStr.match(/\{[\s\S]*\}/);
                if (jsonMatch) {
                    finalResult = JSON.parse(jsonMatch[0]);
                } else {
                    finalResult = { raw: resultText };
                }
            } catch (e) {
                console.error("JSON parse error in analyze-doctor-pain:", e);
                finalResult = { raw: resultText };
            }

            res.json({ result: finalResult });
        } catch (geminiError) {
            console.error('Gemini API exhausted or failed in analyze-doctor-pain. Using fallback.', geminiError.message);

            const fallback = {
                typesOfPain: ["Somatic localized pain", "Musculoskeletal tension"],
                possibleDiseases: ["Muscle strain", "Minor inflammation", "Local tissue fatigue"],
                causes: ["Overuse or repetitive motion", "Postural stress", "Minor physical impact"],
                riskLevel: intensity === 'High' ? "Moderate" : "Low",
                homeRemedies: ["Rest the affected area", "Apply ice pack for 15 mins", "Gentle range-of-motion stretching"],
                foodGuidance: ["Stay hydrated (8+ glasses of water)", "Increase magnesium-rich foods (spinach, nuts)", "Vitamin C for tissue repair"],
                medicineGuidance: ["Consider OTC Ibuprofen or Paracetamol for pain", "Topical pain relief creams", "Consult pharmacist for dosage"],
                doctorConsultation: ["If pain persists for more than 72 hours", "If you develop fever or redness", "If mobility is severely restricted"],
                preventionTips: ["Regular stretching before activity", "Improve ergonomic setup", "Avoid lifting heavy objects temporarily"],
                emergencyWarningSigns: ["Sudden numbness or tingling", "Loss of bladder/bowel control", "Severe, worsening localized swelling"]
            };

            res.json({ result: fallback });
        }
    } catch (error) {
        console.error('Error in analyze-doctor-pain:', error);
        res.status(500).json({ error: 'Failed to analyze doctor pain data.', details: error.message });
    }
});

module.exports = router;

