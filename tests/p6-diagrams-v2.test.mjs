import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDir = mkdtempSync(join(tmpdir(), 'p6-diagrams-v2-'));
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = join(tempDir, 'test.sqlite');
process.env.SESSION_SECRET = 'p6-test-session-secret-at-least-32-characters';
process.env.ADMIN_EMAIL = 'p6-tests@example.invalid';

const { isDarkChalkboard, cleanChalkboardRgba, computeEdgeOverlapScore } = await import('../src/services/image/chalkboard-clean.js');
const { evaluateDiagramGateV2, selectDiagramCandidateV2, deriveRequiredDiagramLabels } = await import('../src/services/image/diagram.score.js');
const { extractSvgTextLabels } = await import('../src/services/image/diagram-v2.service.js');

function image(width, height, background = [255,255,255,255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let i=0; i<data.length; i+=4) data.set(background, i);
  return data;
}
function line(data, width, x1, y1, x2, y2, color = [0,0,0,255]) {
  const dx=Math.abs(x2-x1), sx=x1<x2?1:-1, dy=-Math.abs(y2-y1), sy=y1<y2?1:-1;
  let err=dx+dy, x=x1, y=y1;
  while (true) {
    const i=(y*width+x)*4; data.set(color,i);
    if(x===x2&&y===y2)break;
    const e2=2*err;if(e2>=dy){err+=dy;x+=sx;}if(e2<=dx){err+=dx;y+=sy;}
  }
}
const perfectRubric = { geometric_structure:1, scientific_correctness:1, labels_and_annotations:1, question_consistency:1, visual_quality:1 };

test('chalkboard cleaner preserves white diagram strokes as dark ink and removes saturated annotations', () => {
  const width=8,height=4, rgba=image(width,height,[42,45,48,255]);
  rgba.set([238,238,238,255],(1*width+1)*4); // original white diagram line
  rgba.set([240,25,25,255],(1*width+2)*4);   // red annotation
  rgba.set([240,220,20,255],(1*width+3)*4);  // yellow annotation
  assert.equal(isDarkChalkboard(rgba,width,height),true);
  const cleaned=cleanChalkboardRgba(rgba,width,height);
  const whiteLine=(1*width+1)*4, red=(1*width+2)*4, yellow=(1*width+3)*4;
  assert.ok(cleaned[whiteLine] < 40 && cleaned[whiteLine+1] < 40 && cleaned[whiteLine+2] < 40);
  assert.deepEqual([...cleaned.slice(red,red+4)],[255,255,255,255]);
  assert.deepEqual([...cleaned.slice(yellow,yellow+4)],[255,255,255,255]);
});

test('Sobel edge overlap is high for aligned geometry and low for shifted geometry', () => {
  const width=32,height=32,a=image(width,height),aligned=image(width,height),shifted=image(width,height);
  line(a,width,4,5,4,26); line(a,width,4,26,26,26);
  line(aligned,width,4,5,4,26); line(aligned,width,4,26,26,26);
  line(shifted,width,19,5,19,26); line(shifted,width,19,26,29,26);
  const good=computeEdgeOverlapScore(a,aligned,width,height);
  const bad=computeEdgeOverlapScore(a,shifted,width,height);
  assert.ok(good > 0.95, 'aligned score=' + good);
  assert.ok(bad < 0.70, 'mismatched score=' + bad);
});

test('computed diagram gate hard-fails missing labels despite perfect LLM rubric', () => {
  const result=evaluateDiagramGateV2({rubric:perfectRubric,requiredLabels:['A','B','30°'],ocrLabels:['A','B'],renderMode:'faithful_crop'});
  assert.equal(result.approved,false);
  assert.equal(result.needsReview,true);
  assert.ok(result.hardFailures.some(x=>x.rule_id==='missing_required_label'&&x.label==='30°'));
});

test('computed diagram gate hard-fails a wrong angle even with perfect LLM scores', () => {
  const result=evaluateDiagramGateV2({rubric:perfectRubric,requiredLabels:['∠ABC'],ocrLabels:['∠ABD'],renderMode:'faithful_crop'});
  assert.equal(result.approved,false);
  assert.ok(result.hardFailures.some(x=>x.rule_id==='wrong_angle_or_value'));
});

test('cleaned crop label-loss guard flags Smooth and u=0 absent from stem', () => {
  const result=evaluateDiagramGateV2({
    rubric:perfectRubric,requiredLabels:['Smooth','u=0'],ocrLabels:['Smooth','u=0'],
    cleanedOcrLabels:[],stemText:'A block moves on a surface.',renderMode:'cleaned_crop'
  });
  assert.equal(result.approved,false);
  assert.equal(result.needsReview,true);
  assert.deepEqual(result.labelLossFlags.map(x=>x.flag),['cleaned_label_removed','cleaned_label_removed']);
});

test('candidate selection prefers approved faithful crop before cleaned crop or SVG', () => {
  const result=selectDiagramCandidateV2({
    requiredLabels:['A'],stemText:'',rubric:perfectRubric,
    candidates:[
      {renderMode:'svg_redraw',ocrLabels:['A'],edgeOverlapScore:0.99},
      {renderMode:'cleaned_crop',ocrLabels:['A']},
      {renderMode:'faithful_crop',ocrLabels:['A']}
    ]
  });
  assert.equal(result.approved,true);
  assert.equal(result.renderMode,'faithful_crop');
});

test('candidate selection falls back to cleaned crop, then SVG only after crop gates fail', () => {
  const cleaned=selectDiagramCandidateV2({
    requiredLabels:['A','B'],rubric:perfectRubric,
    candidates:[{renderMode:'faithful_crop',ocrLabels:['A']},{renderMode:'cleaned_crop',ocrLabels:['A','B'],cleanedOcrLabels:['A','B']}]
  });
  assert.equal(cleaned.approved,true);
  assert.equal(cleaned.renderMode,'cleaned_crop');
  const svg=selectDiagramCandidateV2({
    requiredLabels:['A'],rubric:perfectRubric,
    candidates:[{renderMode:'faithful_crop',ocrLabels:[]},{renderMode:'svg_redraw',ocrLabels:['A'],edgeOverlapScore:0.8}]
  });
  assert.equal(svg.approved,true);
  assert.equal(svg.renderMode,'svg_redraw');
});

test('figure-requiring question without an approved diagram remains needs_review', () => {
  const result=selectDiagramCandidateV2({
    requiredLabels:['force','30°'],stemText:'Find acceleration.',rubric:perfectRubric,
    candidates:[{renderMode:'faithful_crop',ocrLabels:['force']},{renderMode:'svg_redraw',ocrLabels:['force'],edgeOverlapScore:0.69}]
  });
  assert.equal(result.approved,false);
  assert.equal(result.needsReview,true);
});


test('cleaned crop fails closed when post-cleaning OCR evidence is unavailable', () => {
  const result=evaluateDiagramGateV2({rubric:perfectRubric,requiredLabels:['Smooth'],ocrLabels:['Smooth'],renderMode:'cleaned_crop'});
  assert.equal(result.approved,false);
  assert.ok(result.hardFailures.some(x=>x.rule_id==='cleaned_crop_ocr_unavailable'));
});

test('label-loss guard does not flag a label already carried in the stem', () => {
  const result=evaluateDiagramGateV2({rubric:perfectRubric,requiredLabels:['u=0'],ocrLabels:['u=0'],cleanedOcrLabels:[],stemText:'The initial speed is u = 0.',renderMode:'cleaned_crop'});
  assert.equal(result.labelLossFlags.length,0);
  assert.equal(result.approved,true);
});


test('required labels are deterministically extracted from angles, values and surface descriptors', () => {
  const labels=deriveRequiredDiagramLabels('A smooth surface has u = 0 and angle ABC = 30°.');
  assert.ok(labels.includes('∠ABC'));
  assert.ok(labels.includes('u=0'));
  assert.ok(labels.includes('30°'));
  assert.ok(labels.includes('smooth'));
});


test('computed diagram gate hard-fails an incorrect numeric value', () => {
  const result=evaluateDiagramGateV2({rubric:perfectRubric,requiredLabels:['30°'],ocrLabels:['40°'],renderMode:'faithful_crop'});
  assert.equal(result.approved,false);
  assert.ok(result.hardFailures.some(x=>x.rule_id==='wrong_angle_or_value'));
});
\n
test('wrong angle remains a hard failure when the correct angle is also written in the stem', () => {
  const result=evaluateDiagramGateV2({
    rubric:perfectRubric,requiredLabels:['∠ABC'],ocrLabels:['∠ABC'],
    cleanedOcrLabels:['∠ABD'],stemText:'Given angle ABC, find x.',renderMode:'cleaned_crop'
  });
  assert.equal(result.approved,false);
  assert.ok(result.hardFailures.some(x=>x.rule_id==='wrong_angle_or_value'));
});
\n
test('SVG redraw label extraction reads text nodes without executing markup', () => {
  const labels=extractSvgTextLabels('<svg xmlns="http://www.w3.org/2000/svg"><text>A &amp; B</text><text><tspan>u=0</tspan></text></svg>');
  assert.deepEqual(labels,['A & B','u=0']);
});
\ntest.after(() => rmSync(tempDir,{recursive:true,force:true}));
