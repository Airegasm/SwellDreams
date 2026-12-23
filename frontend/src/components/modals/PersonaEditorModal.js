import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import { useDraft, getDraftKey } from '../../hooks/useDraft';
import { confirmAdultsOnly, textOf } from '../../utils/minorCheck';
import './PersonaEditorModal.css';

// Append b to a unless a already says it (old Body / Additional Notes fold into Appearance / Background).
const mergeText = (a, b) => { const x = String(a || '').trim(), y = String(b || '').trim(); if (!y) return x; if (!x) return y; return x.toLowerCase().includes(y.toLowerCase()) ? x : `${x}\n${y}`; };

function PersonaEditorModal({ isOpen, onClose, onSave, persona }) {
  const { settings } = useApp();
  // Calculate initial data from persona prop
  const initialData = useMemo(() => {
    if (persona) {
      return {
        displayName: persona.displayName || '',
        pronouns: persona.pronouns || 'they/them',
        appearance: mergeText(persona.appearance, persona.bodyProfile),
        background: mergeText(persona.background, persona.relationshipWithInflation),
        personality: persona.personality || '',
        hardInstruct: persona.hardInstruct || '',
        inflationKnowledge: persona.inflationKnowledge || 'unaware',
        inflationDesire: persona.inflationDesire || 'neutral',
        popDesire: persona.popDesire || 'terrified',
        painTolerance: persona.painTolerance || 'normal',
        bellyShape: persona.bellyShape || '',
        callMe: persona.callMe || '',
        avoidNames: persona.avoidNames || '',
        defaultOutfit: persona.defaultOutfit || '',
        likes: persona.likes || '',
        softLimits: persona.softLimits || '',
        hardLimits: persona.hardLimits || '',
        voiceExamples: persona.voiceExamples || '',
        attributes: persona.attributes || {},
        desireToInflateOthers: persona.desireToInflateOthers || 'none',
        desireToPopOthers: persona.desireToPopOthers || 'none',
        disposition: persona.disposition || 'neutral',
        avatar: persona.avatar || '',
        buttons: persona.buttons || [],
        assignedButtons: persona.assignedButtons || []
      };
    }
    // New persona defaults
    return {
      displayName: '',
      pronouns: 'they/them',
      appearance: '',
      background: '',
      personality: '',
      hardInstruct: '',
      inflationKnowledge: 'unaware',
      inflationDesire: 'neutral',
      popDesire: 'terrified',
      painTolerance: 'normal',
      bellyShape: '',
      callMe: '',
      avoidNames: '',
      defaultOutfit: '',
      likes: '',
      softLimits: '',
      hardLimits: '',
      voiceExamples: '',
      attributes: {},
      desireToInflateOthers: 'none',
      desireToPopOthers: 'none',
      disposition: 'neutral',
      avatar: '',
      buttons: [],
      assignedButtons: []
    };
  }, [persona]);

  // Use draft persistence - survives accidental modal dismissal
  const draftKey = getDraftKey('persona', persona?.id);
  const { formData, setFormData, clearDraft, hasDraft } = useDraft(draftKey, initialData, isOpen);

  // Tab state
  const [activeTab, setActiveTab] = useState('basic');

  const [showCropModal, setShowCropModal] = useState(false);
  const [uploadedImage, setUploadedImage] = useState(null);
  const fileInputRef = React.useRef(null);

  // QuickGen state
  const [isGenerating, setIsGenerating] = useState(false);
  const abortControllerRef = useRef(null);

  // Check if LLM is configured
  const isLlmConfigured = useMemo(() => {
    const llm = settings?.llm || {};
    return llm.llmUrl
      || (llm.endpointStandard === 'openrouter' && llm.openRouterApiKey)
      || llm.endpointStandard === 'aihorde';
  }, [settings?.llm?.llmUrl, settings?.llm?.endpointStandard, settings?.llm?.openRouterApiKey]);

  // Cleanup: Abort generation on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  if (!isOpen) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!formData.displayName.trim()) {
      alert('Display name is required');
      return;
    }
    // A draft restored from before the merge may still carry the old Body / Additional Notes keys.
    const { bodyProfile, relationshipWithInflation, ...rest } = formData;
    const data = { ...rest, appearance: mergeText(rest.appearance, bodyProfile), background: mergeText(rest.background, relationshipWithInflation),
      bodyProfile: '', relationshipWithInflation: '' }; // cleared so the server's merge can't re-add them
    if (!confirmAdultsOnly(textOf(data), 'This persona')) return;

    // Clear draft on successful save
    clearDraft();
    onSave(data);
  };

  const handleCancel = () => {
    onClose();
  };

  const handleImageClick = () => {
    fileInputRef.current?.click();
  };

  const handleImageUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('Please upload an image file');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      // Always show resize modal to fit to 3:4 portrait aspect ratio
      setUploadedImage(event.target.result);
      setShowCropModal(true);
    };
    reader.readAsDataURL(file);
  };

  const handleCropSave = (croppedImageData) => {
    setFormData({ ...formData, avatar: croppedImageData });
    setShowCropModal(false);
    setUploadedImage(null);
  };

  const handleCropCancel = () => {
    setShowCropModal(false);
    setUploadedImage(null);
  };



  // QuickGen handlers
  const handleQuickGen = async () => {
    if (!formData.displayName.trim()) {
      alert('Please enter a display name first');
      return;
    }

    if (!formData.pronouns) {
      alert('Please select pronouns first');
      return;
    }

    setIsGenerating(true);

    // Create abort controller
    abortControllerRef.current = new AbortController();

    try {
      const response = await fetch('/api/personas/quickgen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: formData.displayName,
          pronouns: formData.pronouns,
          appearance: formData.appearance || '',
          personality: formData.personality || '',
          background: formData.background || ''
        }),
        signal: abortControllerRef.current.signal
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to generate persona');
      }

      const generated = await response.json();
      setFormData({
        ...formData,
        appearance: generated.appearance,
        personality: generated.personality,
        background: generated.background
      });
    } catch (err) {
      if (err.name === 'AbortError') {
        // User cancelled - don't show error
        return;
      }
      alert(err.message);
    } finally {
      setIsGenerating(false);
      abortControllerRef.current = null;
    }
  };

  const handleAbortGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    setIsGenerating(false);
    abortControllerRef.current = null;
  };

  // (Associated-flows handlers removed — personas no longer assign flows.)














  return (
    <div className="modal-overlay">
      <div className="modal persona-editor-modal">
        <div className="modal-header persona-modal-header">
          <h3>{persona ? 'Edit Persona' : 'New Persona'}</h3>
          {hasDraft && (
            <span className="draft-indicator" title="Unsaved changes restored from previous session">
              Draft restored
            </span>
          )}
          <button className="modal-close" onClick={handleCancel}>&times;</button>
        </div>

        {/* Tab Navigation */}
        <div className="modal-tabs persona-modal-tabs">
          <button
            type="button"
            className={`modal-tab ${activeTab === 'basic' ? 'active' : ''}`}
            onClick={() => setActiveTab('basic')}
          >
            Basic
          </button>
          <button
            type="button"
            className={`modal-tab ${activeTab === 'attributes' ? 'active' : ''}`}
            onClick={() => setActiveTab('attributes')}
          >
            Attributes
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* Basic Tab */}
          <div className="modal-body persona-modal-body" style={{ display: activeTab === 'basic' ? 'block' : 'none' }}>
            <div className="editor-layout">
              {/* Left Column - Basic Info */}
              <div className="editor-left">
                <div className="form-group">
                  <label>Display Name *</label>
                  <input
                    type="text"
                    value={formData.displayName}
                    onChange={(e) => setFormData({ ...formData, displayName: e.target.value })}
                    placeholder="Your character name"
                    required
                  />
                </div>

                <div className="form-group">
                  <label>Pronouns</label>
                  <select
                    value={formData.pronouns}
                    onChange={(e) => setFormData({ ...formData, pronouns: e.target.value })}
                  >
                    <option value="he/him">he/him</option>
                    <option value="she/her">she/her</option>
                    <option value="they/them">they/them</option>
                    <option value="it/its">it/its</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Personality</label>
                  <textarea
                    value={formData.personality}
                    onChange={(e) => setFormData({ ...formData, personality: e.target.value })}
                    placeholder="Describe your character's personality..."
                    rows={4}
                  />
                </div>


                <div className="form-group">
                  <label>Knowledge of Inflation</label>
                  <select
                    value={formData.inflationKnowledge || 'unaware'}
                    onChange={(e) => setFormData({ ...formData, inflationKnowledge: e.target.value })}
                  >
                    <option value="unaware">Unaware — doesn't know what inflation is</option>
                    <option value="confused">Confused — notices something but doesn't understand</option>
                    <option value="partial">Partial — understands the basics but not the full picture</option>
                    <option value="informed">Informed — knows exactly what inflation is</option>
                    <option value="expert">Expert — deeply knowledgeable, may have experience</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Pain Tolerance</label>
                  <select value={formData.painTolerance || 'normal'} onChange={(e) => setFormData({ ...formData, painTolerance: e.target.value })}>
                    <option value="very_low">Very low — hurts early</option>
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="very_high">Very high — barely feels it</option>
                  </select>
                  <div className="form-hint">How fast [Pain] climbs with capacity.</div>
                </div>

                <p className="section-hint">The player's volume at 100% is set once for everyone in Settings → Global → AI Pump Control (default 8000cc), so it always matches your pump calibration.</p>

                {(formData.inflationKnowledge || 'unaware') === 'unaware' && (
                  <p className="section-hint">Knowledge is <strong>Unaware</strong>, so inflation desires are hidden — you can't want what you don't know exists.</p>
                )}
                {!((formData.inflationKnowledge || 'unaware') === 'unaware') && (<>
                <div className="form-group">
                  <label>Desire to be Inflated</label>
                  <select
                    value={formData.inflationDesire || 'neutral'}
                    onChange={(e) => setFormData({ ...formData, inflationDesire: e.target.value })}
                  >
                    <option value="terrified">Terrified — desperately does not want this</option>
                    <option value="reluctant">Reluctant — would prefer not to but may comply</option>
                    <option value="nervous">Nervous — anxious but not fully opposed</option>
                    <option value="neutral">Neutral — neither wants nor resists</option>
                    <option value="curious">Curious — intrigued and willing to try</option>
                    <option value="eager">Eager — actively wants to be inflated</option>
                    <option value="obsessed">Obsessed — craves inflation intensely</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Desire to be Popped</label>
                  <select
                    value={formData.popDesire || 'terrified'}
                    onChange={(e) => setFormData({ ...formData, popDesire: e.target.value })}
                  >
                    <option value="terrified">Terrified — will do anything to avoid popping</option>
                    <option value="dreading">Dreading — deeply fears it but feels it coming</option>
                    <option value="anxious">Anxious — worried about the possibility</option>
                    <option value="resigned">Resigned — accepts it may happen</option>
                    <option value="indifferent">Indifferent — doesn't care either way</option>
                    <option value="curious">Curious — wonders what it would feel like</option>
                    <option value="willing">Willing — okay with popping if it happens</option>
                    <option value="eager">Eager — wants to pop</option>
                  </select>
                </div>
                </>)}

                {/* ---- About you: carried into EVERY card (sent with every reply) ---- */}
                <h4 style={{ margin: '14px 0 4px' }}>About you <span className="section-hint">— follows you into every card</span></h4>
                <div className="form-group">
                  <label>Appearance <span className="section-hint">— body, face, hair (clothes go in Default outfit)</span></label>
                  <textarea rows={3} value={formData.appearance || ''} onChange={(e) => setFormData({ ...formData, appearance: e.target.value })}
                    placeholder={'e.g.\n5\'7", athletic build, soft stomach\nshoulder-length auburn hair, freckles'} />
                  <select value={formData.bellyShape || ''} onChange={(e) => setFormData({ ...formData, bellyShape: e.target.value })} style={{ marginTop: 4 }}>
                    <option value="">Belly shape as it fills — not specified</option>
                    <option value="swells round and forward">Round and forward</option>
                    <option value="spreads wide across the hips">Wide, across the hips</option>
                    <option value="rides high under the ribs">High, under the ribs</option>
                    <option value="sits low and heavy">Low and heavy</option>
                    <option value="grows evenly in every direction">Even all round</option>
                  </select>
                </div>
                <div className="form-group">
                  <label>Background <span className="section-hint">— who you are; keep it true for every story</span></label>
                  <textarea rows={2} value={formData.background || ''} onChange={(e) => setFormData({ ...formData, background: e.target.value })}
                    placeholder="e.g. a 26-year-old lab tech who volunteers for odd studies to pay rent" />
                </div>
                <div className="form-group">
                  <label>What characters call you</label>
                  <input type="text" value={formData.callMe || ''} onChange={(e) => setFormData({ ...formData, callMe: e.target.value })}
                    placeholder="e.g. Sam, or pet names like 'sweetie'" />
                  <input type="text" value={formData.avoidNames || ''} onChange={(e) => setFormData({ ...formData, avoidNames: e.target.value })}
                    placeholder="Never call me… (optional)" style={{ marginTop: 4 }} />
                </div>
                <div className="form-group">
                  <label>Default outfit</label>
                  <input type="text" list="persona-outfit-presets" value={formData.defaultOutfit || ''} onChange={(e) => setFormData({ ...formData, defaultOutfit: e.target.value })}
                    placeholder="What you're wearing when a story doesn't say (e.g. hoodie and leggings)" />
                  <datalist id="persona-outfit-presets"><option value="nude" /><option value="underwear only" /><option value="a hoodie and leggings" /></datalist>
                </div>
                <div className="form-group">
                  <label>Likes <span className="section-hint">— lean into these (one per line)</span></label>
                  <textarea rows={2} value={formData.likes || ''} onChange={(e) => setFormData({ ...formData, likes: e.target.value })} placeholder={'e.g.\nslow build-up\nbeing teased about my size'} />
                </div>
                <div className="form-group">
                  <label>Soft limits <span className="section-hint">— only with build-up / in-story consent</span></label>
                  <textarea rows={2} value={formData.softLimits || ''} onChange={(e) => setFormData({ ...formData, softLimits: e.target.value })} placeholder="one per line" />
                </div>
                <div className="form-group">
                  <label>Hard limits <span className="section-hint">— never, on any card</span></label>
                  <textarea rows={2} value={formData.hardLimits || ''} onChange={(e) => setFormData({ ...formData, hardLimits: e.target.value })} placeholder="one per line" />
                </div>

                {/* ---- Voice: used whenever the AI writes as you (Write as me, guided, event lines, 🪄) ---- */}
                <h4 style={{ margin: '14px 0 4px' }}>Voice <span className="section-hint">— how the AI sounds when it writes as you</span></h4>
                <div className="form-group">
                  <label>Speaking style</label>
                  <textarea rows={2} value={formData.hardInstruct || ''} onChange={(e) => setFormData({ ...formData, hardInstruct: e.target.value })}
                    placeholder="e.g. Speak like a nervous, stammering lab tech." />
                </div>
                <div className="form-group">
                  <label>Example lines <span className="section-hint">— 2-5, one per line</span></label>
                  <textarea rows={3} value={formData.voiceExamples || ''} onChange={(e) => setFormData({ ...formData, voiceExamples: e.target.value })}
                    placeholder={'"Wait — how much more is that?"\n"I-I\'m fine. Totally fine."'} />
                </div>
              </div>

              {/* Right Column - Avatar Upload */}
              <div className="editor-right">
                <label>Persona Avatar</label>
                <div
                  className="avatar-upload-area"
                  onClick={handleImageClick}
                >
                  {formData.avatar ? (
                    <img src={formData.avatar} alt="Persona avatar" className="avatar-preview" />
                  ) : (
                    <div className="avatar-placeholder">
                      <span className="upload-icon">📷</span>
                      <span className="upload-text">Click to upload</span>
                    </div>
                  )}
                  {isGenerating && (
                    <div className="avatar-loading-overlay">
                      <span className="spinner-inline">⏳</span>
                    </div>
                  )}
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageUpload}
                  style={{ display: 'none' }}
                />
                {formData.avatar && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFormData({ ...formData, avatar: '' });
                    }}
                    style={{ marginTop: '0.5rem', width: '100%' }}
                  >
                    Remove Avatar
                  </button>
                )}

                {/* QuickGen Box */}
                {!persona && (
                  <div className="quickgen-box">
                    <div className="quickgen-message">
                      <div className="quickgen-title">Persona QuickGen</div>
                      <div className="quickgen-description">
                        Choose a name, set your pronouns, and press Generate. We'll spin one up for you!
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={isGenerating ? handleAbortGeneration : handleQuickGen}
                      disabled={!isLlmConfigured || !formData.displayName.trim()}
                      style={{ width: '100%' }}
                    >
                      {isGenerating ? 'Abort' : 'Generate'}
                    </button>
                    <div className="quickgen-note">
                      (LLM Connection Required - Speeds may vary)
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="associations-section">
            </div>
          </div>

          <div className="modal-body persona-modal-body" style={{ display: activeTab === 'attributes' ? 'block' : 'none' }}>
            <div className="session-defaults-editor">
              <h4>Personality Attributes</h4>
              <p className="section-hint">How strongly each trait shapes your voice when the AI writes as you (low / medium / high) — always on.</p>

              {[
                { key: 'dominant', label: 'Dominant', hint: 'Take control. Be assertive, commanding, and decisive.' },
                { key: 'submissive', label: 'Submissive', hint: 'Be compliant, yielding, and eager to please.' },
                { key: 'sadistic', label: 'Sadistic', hint: 'Be cruel, teasing, and take pleasure in others\' discomfort.' },
                { key: 'masochistic', label: 'Masochistic', hint: 'Enjoy your own discomfort and pain. Lean into it.' },
                { key: 'sensual', label: 'Sensual', hint: 'Be tender, intimate, and focused on physical connection.' },
                { key: 'sexual', label: 'Sexual', hint: 'Be overtly aroused and flirtatious. Express desire openly.' }
              ].map(({ key, label, hint }) => (
                <div className="form-group" key={key}>
                  <label>{label}: {formData.attributes?.[key] || 0}%</label>
                  <p className="section-hint">{hint}</p>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={formData.attributes?.[key] || 0}
                    onChange={(e) => setFormData(prev => ({
                      ...prev,
                      attributes: { ...prev.attributes, [key]: parseInt(e.target.value) }
                    }))}
                    style={{ width: '100%' }}
                  />
                </div>
              ))}

              <h4 style={{ marginTop: '1.5rem' }}>Inflation Disposition</h4>
              {(formData.inflationKnowledge || 'unaware') === 'unaware' ? (
                <p className="section-hint">Hidden — this persona's Knowledge of Inflation is Unaware (Basic tab).</p>
              ) : (<>
              <p className="section-hint">Always active — defines this persona's baseline attitude toward inflating and popping others.</p>

              <div className="form-group">
                <label>Desire to Inflate Others</label>
                <select
                  value={formData.desireToInflateOthers || 'none'}
                  onChange={(e) => setFormData(prev => ({ ...prev, desireToInflateOthers: e.target.value }))}
                >
                  <option value="none">None — no interest in inflating others</option>
                  <option value="reluctant">Reluctant — would only inflate others if forced</option>
                  <option value="indifferent">Indifferent — doesn't care either way</option>
                  <option value="willing">Willing — happy to inflate others if asked</option>
                  <option value="eager">Eager — actively wants to inflate others</option>
                  <option value="obsessed">Obsessed — driven to inflate others at every opportunity</option>
                  <option value="sadistic">Sadistic — inflates others specifically to cause discomfort</option>
                </select>
              </div>

              <div className="form-group">
                <label>Desire to Pop Others</label>
                <select
                  value={formData.desireToPopOthers || 'none'}
                  onChange={(e) => setFormData(prev => ({ ...prev, desireToPopOthers: e.target.value }))}
                >
                  <option value="none">None — would never intentionally pop someone</option>
                  <option value="avoidant">Avoidant — actively tries to prevent popping</option>
                  <option value="careless">Careless — doesn't worry about it happening</option>
                  <option value="curious">Curious — wonders what would happen</option>
                  <option value="willing">Willing — okay with it if it happens</option>
                  <option value="eager">Eager — actively tries to push others to pop</option>
                  <option value="sadistic">Sadistic — wants to make others pop and enjoys it</option>
                </select>
              </div>
              </>)}
            </div>
          </div>


          <div className="modal-footer persona-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={handleCancel}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              {persona ? 'Update' : 'Create'} Persona
            </button>
          </div>
        </form>
      </div>

      {/* Enhancement Overlay During Generation */}
      {isGenerating && <div className="enhancement-overlay" />}

      {/* Image Crop Modal */}
      {showCropModal && (
        <ImageCropModal
          image={uploadedImage}
          onSave={handleCropSave}
          onCancel={handleCropCancel}
        />
      )}

    </div>
  );
}

// Interactive Crop Modal Component (3:4 aspect ratio)
function ImageCropModal({ image, onSave, onCancel }) {
  const containerRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const [imageObj, setImageObj] = React.useState(null);
  const [displayScale, setDisplayScale] = React.useState(1);
  const [crop, setCrop] = React.useState({ x: 0, y: 0, width: 100, height: 133 });
  const [dragging, setDragging] = React.useState(false);
  const [dragStart, setDragStart] = React.useState({ x: 0, y: 0 });

  // Output dimensions: 9:16 portrait aspect ratio
  const OUTPUT_WIDTH = 512;
  const OUTPUT_HEIGHT = 911;
  const ASPECT_RATIO = 9 / 16;

  // Load image
  React.useEffect(() => {
    const img = new Image();
    img.onload = () => {
      setImageObj(img);

      // Calculate display scale to fit in modal (max 500px wide)
      const maxDisplayWidth = 500;
      const scale = img.width > maxDisplayWidth ? maxDisplayWidth / img.width : 1;
      setDisplayScale(scale);

      // Initialize crop box - as large as possible while maintaining aspect ratio
      const maxCropWidth = img.width;
      const maxCropHeight = img.height;
      let cropWidth, cropHeight;

      if (maxCropWidth / maxCropHeight > ASPECT_RATIO) {
        // Image is wider - constrain by height
        cropHeight = maxCropHeight;
        cropWidth = cropHeight * ASPECT_RATIO;
      } else {
        // Image is taller - constrain by width
        cropWidth = maxCropWidth;
        cropHeight = cropWidth / ASPECT_RATIO;
      }

      // Center the crop
      setCrop({
        x: (img.width - cropWidth) / 2,
        y: (img.height - cropHeight) / 2,
        width: cropWidth,
        height: cropHeight
      });
    };
    img.src = image;
  }, [image]);

  // Handle mouse down on crop box
  const handleMouseDown = (e) => {
    e.preventDefault();
    const rect = containerRef.current.getBoundingClientRect();
    setDragging(true);
    setDragStart({
      x: e.clientX - rect.left - crop.x * displayScale,
      y: e.clientY - rect.top - crop.y * displayScale
    });
  };

  // Handle mouse move
  React.useEffect(() => {
    if (!dragging || !imageObj) return;

    const handleMouseMove = (e) => {
      const rect = containerRef.current.getBoundingClientRect();
      let newX = (e.clientX - rect.left - dragStart.x) / displayScale;
      let newY = (e.clientY - rect.top - dragStart.y) / displayScale;

      // Constrain to image bounds
      newX = Math.max(0, Math.min(newX, imageObj.width - crop.width));
      newY = Math.max(0, Math.min(newY, imageObj.height - crop.height));

      setCrop(prev => ({ ...prev, x: newX, y: newY }));
    };

    const handleMouseUp = () => {
      setDragging(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [dragging, dragStart, displayScale, imageObj, crop.width, crop.height]);

  const handleSave = () => {
    if (!imageObj) return;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    canvas.width = OUTPUT_WIDTH;
    canvas.height = OUTPUT_HEIGHT;

    // Draw cropped portion scaled to output size
    ctx.drawImage(
      imageObj,
      crop.x, crop.y, crop.width, crop.height,
      0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT
    );

    const croppedData = canvas.toDataURL('image/jpeg', 0.9);
    onSave(croppedData);
  };

  if (!imageObj) return null;

  const displayWidth = imageObj.width * displayScale;
  const displayHeight = imageObj.height * displayScale;

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal crop-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Crop Avatar</h3>
          <button className="modal-close" onClick={onCancel}>&times;</button>
        </div>
        <div className="modal-body">
          <p className="text-muted" style={{ marginBottom: '1rem' }}>Drag the crop area to select portion</p>
          <div
            ref={containerRef}
            className="crop-container"
            style={{
              width: displayWidth,
              height: displayHeight,
              position: 'relative',
              margin: '0 auto',
              overflow: 'hidden'
            }}
          >
            {/* Base image */}
            <img
              src={image}
              alt="Crop source"
              style={{
                width: displayWidth,
                height: displayHeight,
                display: 'block'
              }}
            />
            {/* Darkened overlay */}
            <div style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(0,0,0,0.6)',
              pointerEvents: 'none'
            }} />
            {/* Crop window (shows through) */}
            <div
              onMouseDown={handleMouseDown}
              style={{
                position: 'absolute',
                left: crop.x * displayScale,
                top: crop.y * displayScale,
                width: crop.width * displayScale,
                height: crop.height * displayScale,
                border: '2px solid #4CAF50',
                boxShadow: '0 0 0 9999px rgba(0,0,0,0.6)',
                cursor: dragging ? 'grabbing' : 'grab',
                backgroundImage: `url(${image})`,
                backgroundSize: `${displayWidth}px ${displayHeight}px`,
                backgroundPosition: `-${crop.x * displayScale}px -${crop.y * displayScale}px`
              }}
            />
          </div>
          <canvas ref={canvasRef} style={{ display: 'none' }} />
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave}>Save</button>
        </div>
      </div>
    </div>
  );
}

export default PersonaEditorModal;
