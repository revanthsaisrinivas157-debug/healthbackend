const mongoose = require('mongoose');

const painRecordSchema = new mongoose.Schema({
  meshName: {
    type: String,
    required: true,
    trim: true
  },
  anatomicalRegion: {
    type: String,
    required: true,
    trim: true
  },
  painLevel: {
    type: Number,
    required: true,
    min: 0,
    max: 10
  },
  painType: {
    type: String,
    enum: ['Acute', 'Chronic', 'Neuropathic', 'Referred', 'Visceral', 'Somatic', 'Other'],
    default: 'Acute'
  },
  duration: {
    type: String,
    trim: true
  },
  notes: {
    type: String,
    trim: true
  },
  timestamp: {
    type: Date,
    default: Date.now
  },
  patientName: {
    type: String,
    trim: true
  },
  patientAge: {
    type: String,
    trim: true
  },
  painLocation: {
    type: String,
    trim: true
  },
  severity: {
    type: String,
    trim: true
  },
  additionalSymptoms: {
    type: String,
    trim: true
  },
  aiAnalysis: {
    type: Object
  },
  analysis_en: {
    type: Object
  },
  analysis_te: {
    type: Object
  },
  riskLevel: {
    type: String
  },
  suggestedStream: {
    type: String,
    trim: true,
    default: 'General'
  },
  language: {
    type: String,
    default: 'en'
  },
  status: {
    type: String,
    enum: ['PENDING', 'VERIFIED', 'MODIFIED_VERIFIED', 'REJECTED'],
    default: 'PENDING'
  },
  verifiedByDoctor: {
    type: Boolean,
    default: false
  },
  doctorNotes: {
    type: String
  },
  verifiedBy: {
    type: String
  },
  verifiedAt: {
    type: Date
  }
});

module.exports = mongoose.model('PainRecord', painRecordSchema);
