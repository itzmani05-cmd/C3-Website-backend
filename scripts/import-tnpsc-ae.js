// Imports data/ae_civil_*.json into the practice questions of the "TNPSC AE - Civil Engineering" exam.
// Run from the server folder:
//   node scripts/import-tnpsc-ae.js            dry run: shows where every question would go, writes nothing
//   node scripts/import-tnpsc-ae.js --commit   inserts the questions
//   node scripts/import-tnpsc-ae.js --undo     deletes what this script inserted, unless edited since
// Safe to run again: a question already in the exam with the same text and options is skipped.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const Unit = require('../models/Unit');
const Topic = require('../models/Topic');
const PracticeQuestion = require('../models/PracticeQuestion');

const EXAM_NAME = 'TNPSC AE - Civil Engineering';
const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const TAG = 'import:tnpsc-ae:';

// [unit number, topic name]
const MATERIALS = [1, 'Engineering Materials (Properties & Tests)'];
const MASONRY = [1, 'Construction Practices: Masonry'];
const STRESSES = [3, 'Stresses and Strains'];
const BENDING = [3, 'Theory of Simple Bending'];
const FAILURE = [3, 'Stress Transformations & Failure Theories'];
const COG = [3, 'Centre of Gravity & Moment of Inertia'];
const PERMEABILITY = [5, 'Permeability of Soil'];
const LSD = [7, 'Limit State Design Concepts'];
const PIPES = [8, 'Flow through Pipes (Losses)'];
const HIGHWAY = [9, 'Highway Engineering'];
const ESTIMATION = [10, 'Estimation'];

const has = (q, pattern) => pattern.test([q.question, ...Object.values(q.options)].join(' '));
// Only the question text, for words that also turn up as wrong options.
const asks = (q, pattern) => pattern.test(q.question);
const masonry = (q) => (asks(q, /masonry|brick ?work|\bbond\b|queen closer|king closer|plumb bob/i) ? MASONRY : MATERIALS);

// Keyed by the file's topicName. A function chooses between topics using the question text.
const MAP = {
  building_materials: {
    'Building Stones and Rocks': masonry,
    'Bricks and Brick Masonry': masonry,
    'Cement, Lime and Mortar': MATERIALS,
    Concrete: MATERIALS,
    Aggregates: MATERIALS,
    'Timber and Wood Based Product': MATERIALS,
    'Paints and Varnishes': MATERIALS,
    'Asbestos, Stair, Bituminous Material and Miscellaneous': MATERIALS
  },
  surveying: {
    'Fundamentals of Surveying': (q) => (asks(q, /triangulation/i) ? [2, 'Triangulation'] : [2, 'Basics of Surveying']),
    'Linear Measurements': (q) => (asks(q, /\bEDM\b|electronic|total station|tellurometer|geodimeter/i) ? [2, 'Modern Surveying Techniques'] : [2, 'Chain Surveying']),
    'Compass Surveying': [2, 'Compass Surveying'],
    'Theodolite and Tacheometry': (q) => (has(q, /tach|stadia|anallactic|anallatic|subtense|staff intercept|multiplying constant/i) ? [2, 'Tacheometry'] : [2, 'Theodolite Surveying']),
    Traversing: [2, 'Traversing'],
    Levelling: [2, 'Levelling'],
    Curves: [2, 'Theodolite Surveying'],
    'Measurement of Area and Volume': [2, 'Computation of Area and Volume: L.S. and C.S.'],
    'Plane Table': [2, 'Plane Table Surveying'],
    Contouring: [2, 'Contouring'],
    Miscellaneous: (q) => (asks(q, /planimeter/i) ? [2, 'Computation of Area and Volume: L.S. and C.S.'] : [2, 'Modern Surveying Techniques'])
  },
  strength_of_materials: {
    'Elastic Constants': STRESSES,
    'Simple Stress and Strain': STRESSES,
    'Mechanical Properties of Materials': STRESSES,
    'Strain Energy': STRESSES,
    'Thermal Stresses': STRESSES,
    'Composite Bars': STRESSES,
    'Thin and Thick Cylinders': STRESSES,
    'Shear Force and Bending Moment': [3, 'Beams: SFD & BMD'],
    'Types of Beams and Supports': [3, 'Beams: SFD & BMD'],
    'Deflection of Beams': [3, 'Deflection of Beams'],
    "Principal Stresses and Mohr's Circle": FAILURE,
    'Theories of Failure': FAILURE,
    'Bending Stresses in Beams': BENDING,
    'Shear Stresses in Beams': BENDING,
    'Shear Centre': BENDING,
    Torsion: [3, 'Torsion'],
    Springs: [3, 'Torsion'],
    Columns: [4, 'Theory of Columns'],
    'Moment of Inertia': COG,
    'Centroid and Centre of Gravity': COG,
    Friction: [3, 'Friction']
  },
  structural_analysis: {
    'Determinacy and Stability': [4, 'Introduction to Analysis of Structures'],
    'Equilibrium and Mechanics': [3, 'Forces: Types & Laws'],
    'Methods of Structural Analysis': (q) => {
      if (asks(q, /slope.deflection|stiffness|displacement|moment distribution|kani/i)) return [4, 'Displacement / Stiffness Methods of Analysis'];
      if (asks(q, /flexibility|force method|compatibility|three.moment|consistent deformation|castigliano/i)) return [4, 'Force / Flexibility Methods of Analysis'];
      return [4, 'Introduction to Analysis of Structures'];
    },
    'Fixed End Moments and Moment Distribution': [4, 'Displacement / Stiffness Methods of Analysis'],
    Trusses: [3, 'Analysis of Plane Trusses'],
    'Influence Line Diagrams': [4, 'Moving Loads and Influence Lines'],
    Arches: [4, 'Arches']
  },
  soil_mechanics: {
    'Origin of Soil and Soil Water Relationship': (q) => (asks(q, /transported|residual|loess|deposit|glaci|aeolian|alluvial|weathering|parent rock|formed|formation/i)
      ? [5, 'Formation & Types of Soils']
      : [5, 'Physical Properties and Testing of Soils']),
    'Classification of Soil': [5, 'Classification of Soils for Engineering Practice'],
    'Clay Mineral and Soil Structure': [5, 'Formation & Types of Soils'],
    'Soil Compaction': [5, 'Compaction of Soil'],
    'Effective Stress, Capillarity and Permeability': PERMEABILITY,
    'Seepage through Soil': PERMEABILITY,
    'Compressibility and Consolidation': [5, 'Theory of Consolidation'],
    'Shear Strength of Soil': [5, 'Shear Strength of Soil'],
    'Earth Pressure and Retaining Walls': [7, 'Design of Retaining Wall'],
    'Shallow Foundation': [5, 'Shallow Foundations'],
    'Deep Foundation': [5, 'Pile Foundation'],
    'Soil Exploration': [5, 'Soil Exploration & Sampling Techniques'],
    'Expansive Soils': [5, 'Ground Improvement Techniques']
  },
  environmental_engineering: {
    'Water Demand, Source and Conveyance': [6, 'Sources & Demand of Water'],
    'Quality Parameters of Water': [6, 'Characteristics, Analysis of Water & Water Borne Diseases'],
    'Treatment of Water': [6, 'Functional Design of Water Treatment'],
    'Distribution System': [6, 'Water Distribution System & Pipe Network Analysis'],
    'Waste Water Characteristics': [6, 'Characteristics and Composition of Sewage'],
    'Biochemical Reactions in Waste Water': [6, 'Characteristics and Composition of Sewage'],
    'Design of Sewerage System and Sewer Appurtenances': [6, 'Planning and Design of Sewerage System & Storm Water Drain'],
    'Sewage Treatment': [6, 'Sewage Treatment and Disposal'],
    'Solid Waste Management': [6, 'Solid Waste Management'],
    'Air Pollution': [6, 'Air and Noise Pollution Control']
  },
  rcc_design: {
    'Introduction to LSM and WSM': (q) => (asks(q, /working stress|\bWSM\b|modular ratio|permissible stress/i) ? [7, 'Working Stress Design Concepts'] : LSD),
    'Limit State of Collapse in Shear': LSD,
    'Bond and Anchorage': LSD,
    'Design of Beams': [7, 'Design of Beam (singly,doubly reinforced & flanged sections)'],
    'Design of Slabs': [7, 'Design of Slabs'],
    Columns: [7, 'Design of Columns & Footings'],
    Footings: [7, 'Design of Columns & Footings'],
    'Retaining Wall, Staircase, Water Tank and Lintels': (q) => {
      if (asks(q, /retaining|counterfort|cantilever wall/i)) return [7, 'Design of Retaining Wall'];
      if (asks(q, /tank|liquid/i)) return [7, 'Design of Liquid Storage Structures (elevated and underground)'];
      return [7, 'Staircase & Lintel'];
    },
    'Prestressed Concrete': (q) => (asks(q, /system|method|tensioning|tensioned|anchorage|loss|freyssinet/i)
      ? [7, 'Pre-stressing - Systems and Methods']
      : [7, 'Design of Pre-Stressed Members for Flexure'])
  },
  steel_design: {
    'General Design Requirements': LSD,
    Connections: [7, 'Design of Bolted and Welded Connections'],
    'Design of Tension Members': [7, 'Design of Tension Members'],
    'Design of Compression Members': [7, 'Design of Columns and Bases'],
    'Design of Beams': [7, 'Design of Beams'],
    'Design of Plate Girders': [7, 'Design of Plate Girder and Gantry Girders'],
    'Plastic Analysis': [4, 'Plastic Theory'],
    'Industrial Building': [7, 'Design of Members of Truss']
  },
  hydraulics: {
    'Fluid Properties': [8, 'Fluid Properties (Basics)'],
    'Model Analysis and Dimensional Analysis': [8, 'Fluid Properties (Basics)'],
    'Hydrostatic Pressure': [8, 'Hydrostatic Pressure'],
    'Liquid in Relative Equilibrium': [8, 'Hydrostatic Pressure'],
    'Buoyancy and Floatation': [8, 'Hydrostatic Pressure'],
    'Fluid Kinematics': [8, 'Kinematics of Flow'],
    'Fluid Dynamics': [8, 'Fluid Dynamics'],
    'Boundary Layer Theory': [8, 'Fluid Dynamics'],
    'Drag and Lift': [8, 'Fluid Dynamics'],
    'Weirs and Notches': [8, 'Flow Measurement in Channel'],
    'Laminar Flow': PIPES,
    'Turbulent Flow': PIPES,
    'Flow Through Pipes': PIPES,
    'Open Channel Flow': [8, 'Open Channel Flow'],
    'Hydraulic Machines': [8, 'Types of Pumps and Characteristics']
  },
  irrigation_engineering: {
    'Hydrological Cycle': [8, 'Runoff Estimation'],
    'Runoff and Hydrograph': (q) => (asks(q, /hydrograph|s.curve/i) ? [8, 'Hydrograph'] : [8, 'Runoff Estimation']),
    Floods: (q) => (asks(q, /routing/i) ? [8, 'Flood Routing'] : [8, 'Flood Control (measurement,prediction)']),
    'Ground Water Hydrology': [8, 'Ground water hydrology (Additional)'],
    'Irrigation and Methods of Irrigation': [8, 'Irrigation Methods'],
    'Water Requirement of Crops, Soil Moisture and Plant Relationship': [8, 'Soil Plant Water Relationship & Water Requirements'],
    'Canal Design': (q) => (asks(q, /water.?logg|reclamation/i) ? [8, 'Water Logging and Land Reclamation'] : [8, 'Design of Alluvial Canals']),
    'Hydraulic Structures and River Training': (q) => (asks(q, /aqueduct|syphon|siphon|super.?passage|level crossing|cross.drainage/i)
      ? [8, 'Cross Drainage Works']
      : [8, 'Design of Head Works (Dam, Reservoir)'])
  },
  transportation_engineering: {
    'Highway Development and Planning': HIGHWAY,
    'Geometric Design': HIGHWAY,
    'Surface Highway Materials': HIGHWAY,
    'Pavement Design': HIGHWAY,
    'Highway Construction': HIGHWAY,
    'Traffic Engineering': [9, 'Traffic Engineering'],
    'Railway and Airport': (q) => (has(q, /runway|airport|air ?craft|aerodrome|taxiway|wind rose|apron|hangar/i) ? [9, 'Airport Engineering'] : [9, 'Railway Engineering'])
  },
  estimating_costing: {
    'Types of Estimates and Units of Measurement': ESTIMATION,
    'Brickwork, Masonry and Plastering': ESTIMATION,
    'Earthwork, Roads and Excavation': ESTIMATION,
    'Concrete, RCC and Steel': ESTIMATION,
    'Rate Analysis, Labour and Specifications': (q) => (asks(q, /tender|contract|earnest money|security deposit/i) ? [10, 'Tender'] : ESTIMATION),
    'Miscellaneous Items of Work': ESTIMATION,
    'Valuation and Depreciation': [10, 'Building Valuation'],
    'Planning and Project Scheduling': [10, 'Project Management']
  }
};

const clean = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const identity = (q) => [q.question, q.options.a, q.options.b, q.options.c, q.options.d].map(clean).join('|');

const loadTopics = async (examId) => {
  const units = await Unit.find({ examId }).lean();
  const topics = await Topic.find({ unitId: { $in: units.map((u) => u._id) } }).lean();
  const unitById = new Map(units.map((u) => [String(u._id), u]));
  return new Map(topics.map((t) => {
    const unit = unitById.get(String(t.unitId));
    return [`${unit.order}|${clean(t.name)}`, { topicId: t._id, unitId: unit._id }];
  }));
};

const main = async () => {
  const commit = process.argv.includes('--commit');
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const exam = await Exam.findOne({ name: EXAM_NAME });
  if (!exam) throw new Error(`Exam "${EXAM_NAME}" was not found.`);

  if (process.argv.includes('--undo')) {
    const filter = { examId: exam._id, updatedBy: { $regex: `^${TAG}` }, verified: false };
    const { deletedCount } = await PracticeQuestion.deleteMany(filter);
    console.log(`Deleted ${deletedCount} imported question(s).`);
    return;
  }

  const topics = await loadTopics(exam._id);
  const existing = await PracticeQuestion.find({ examId: exam._id }).select('question options').lean();
  const seen = new Set(existing.map(identity));

  const docs = [];
  const perTopic = new Map();
  const problems = [];
  let skipped = 0;

  for (const [file, rules] of Object.entries(MAP)) {
    const { questions } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `ae_civil_${file}.json`), 'utf8'));
    for (const q of questions) {
      const rule = rules[q.topicName];
      if (!rule) {
        problems.push(`${file} #${q.sNo}: no mapping for topic "${q.topicName}"`);
        continue;
      }
      const [order, name] = typeof rule === 'function' ? rule(q) : rule;
      const target = topics.get(`${order}|${clean(name)}`);
      if (!target) {
        problems.push(`${file} #${q.sNo}: unit ${order} has no topic "${name}"`);
        continue;
      }
      const key = identity(q);
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);

      const doc = new PracticeQuestion({
        examId: exam._id,
        unitId: target.unitId,
        topicId: target.topicId,
        type: q.type,
        answerType: q.answerType,
        question: q.question,
        options: q.options,
        correct_answer: q.correct_answer,
        explanation: q.explanation,
        year: q.year,
        source: q.source,
        marks: q.marks,
        verified: false,
        updatedBy: `${TAG}${file}`
      });
      const invalid = doc.validateSync();
      if (invalid) {
        problems.push(`${file} #${q.sNo}: ${invalid.message}`);
        continue;
      }
      docs.push(doc);
      const label = `${String(order).padStart(2, '0')} ${name}`;
      perTopic.set(label, (perTopic.get(label) || 0) + 1);
    }
  }

  [...perTopic].sort().forEach(([label, n]) => console.log(String(n).padStart(5), label));
  console.log(`\nTo insert: ${docs.length} | skipped as duplicates: ${skipped} | problems: ${problems.length}`);
  problems.slice(0, 20).forEach((p) => console.log('  ', p));

  if (!commit) {
    console.log('Dry run: nothing was written. Add --commit to insert.');
  } else if (problems.length) {
    throw new Error('Fix the problems above first. Nothing was written.');
  } else if (docs.length) {
    await PracticeQuestion.insertMany(docs);
    console.log(`Inserted ${docs.length} question(s).`);
  }
};

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
