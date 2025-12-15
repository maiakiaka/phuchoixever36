
import React, { useState, useRef, useEffect } from 'react';
import JSZip from 'jszip';
import SettingsPanel from './components/SettingsPanel';
import SceneView from './components/SceneView';
import HeaderImageCard from './components/HeaderImageCard';
import { AppSettings, AspectRatio, ScriptResponse, VehicleAnalysis, SceneData } from './types';
import { generateRestorationScript, generateSceneImage, editGeneratedImage, generateImageFromReference, analyzeVehicle, generateInitialVehicleFromUpload, setApiKeys } from './services/geminiService';
import { Sparkles, ScrollText, Loader2, X, Check, Languages, Wand2, Save, Upload, FilePlus, FolderOpen, FolderDown, Key, Trash2, Plus, FileText, AlertTriangle, FastForward, Play, Pause } from 'lucide-react';

type HeaderImageKey = 
  | 'mainCharacter' 
  | 'workshop' 
  | 'initialVehicle' 
  | 'finalVehicle'
  | 'initialPartsEngine' 
  | 'finalPartsEngine'
  | 'initialPartsFrame' 
  | 'finalPartsFrame'
  | 'initialPartsBody' 
  | 'finalPartsBody'
  | 'initialPartsInterior' 
  | 'finalPartsInterior';

type EditTarget = 
  | { type: 'header'; key: HeaderImageKey }
  | { type: 'scene'; sceneNumber: number; frameType: 'start' | 'end' };

// Define Project Data Structure for Save/Load
interface ProjectData {
    version: number;
    timestamp: number;
    projectName: string;
    settings: AppSettings;
    idea: string;
    scriptData: ScriptResponse | null;
    analysisResult: VehicleAnalysis | null;
    uploadedVehicleImage: string | null;
}

const LOCAL_STORAGE_KEY = 'luxury_restore_autosave';
const API_KEY_STORAGE_KEY = 'luxury_restore_api_keys';

const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>({
    aspectRatio: AspectRatio.Landscape,
    sceneCount: 5,
    isCustomCount: false
  });
  
  const [projectName, setProjectName] = useState<string>('Untitled Project');
  const [idea, setIdea] = useState<string>('');
  const [scriptData, setScriptData] = useState<ScriptResponse | null>(null);
  const [isGeneratingScript, setIsGeneratingScript] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Analysis State
  const [uploadedVehicleImage, setUploadedVehicleImage] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analysisResult, setAnalysisResult] = useState<VehicleAnalysis | null>(null);

  // Global Language State
  const [displayLanguage, setDisplayLanguage] = useState<'vi' | 'en'>('vi');

  // Modal States
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [editPrompt, setEditPrompt] = useState<string>('');
  const [isProcessingEdit, setIsProcessingEdit] = useState<boolean>(false);

  // Auto Gen State
  const [isAutoGenerating, setIsAutoGenerating] = useState<boolean>(false);
  const [autoRunStartScene, setAutoRunStartScene] = useState<number>(1);
  const [autoStats, setAutoStats] = useState<{ completed: number, total: number, errors: number, errorLog: string[] } | null>(null);
  const shouldPauseRef = useRef<boolean>(false);
  
  // Batch Download State
  const [isDownloadingAll, setIsDownloadingAll] = useState<boolean>(false);

  // Key Manager State
  const [showKeyModal, setShowKeyModal] = useState<boolean>(false);
  const [apiKeys, setApiKeysState] = useState<string[]>([]);
  const [newKeyInput, setNewKeyInput] = useState<string>('');

  const projectFileInputRef = useRef<HTMLInputElement>(null);

  // --- INITIALIZATION ---

  useEffect(() => {
      // 1. Load API Keys
      const savedKeys = localStorage.getItem(API_KEY_STORAGE_KEY);
      if (savedKeys) {
          try {
              const keys = JSON.parse(savedKeys);
              if (Array.isArray(keys)) {
                  setApiKeysState(keys);
                  setApiKeys(keys); // Pass to Service
              }
          } catch (e) {
              console.error("Failed to parse API keys", e);
          }
      }

      // 2. Load Project Auto-save
      const savedData = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (savedData) {
          try {
              const json = JSON.parse(savedData) as ProjectData;
              setProjectName(json.projectName || 'Untitled Project');
              setSettings(json.settings);
              setIdea(json.idea);
              setAnalysisResult(json.analysisResult);
              setUploadedVehicleImage(json.uploadedVehicleImage);
              setScriptData(json.scriptData);
              console.log("Auto-loaded project from LocalStorage");
          } catch (e) {
              console.error("Failed to load auto-save data", e);
          }
      }
  }, []);

  // Save to LocalStorage when data changes (Debounced)
  useEffect(() => {
      const saveData = setTimeout(() => {
          const projectData: ProjectData = {
              version: 1,
              timestamp: Date.now(),
              projectName,
              settings,
              idea,
              scriptData,
              analysisResult,
              uploadedVehicleImage
          };

          try {
              localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(projectData));
          } catch (e) {
              console.warn("LocalStorage quota exceeded. Trying to save text-only version...");
              try {
                  const textOnlyData = {
                      ...projectData,
                      uploadedVehicleImage: null,
                      scriptData: scriptData ? {
                          ...scriptData,
                          headerImages: {},
                          scenes: scriptData.scenes.map(s => ({
                              ...s,
                              imageData: {}
                          }))
                      } : null
                  };
                  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(textOnlyData));
              } catch (innerE) {
                  console.error("Failed to save even text-only version", innerE);
              }
          }
      }, 2000);

      return () => clearTimeout(saveData);
  }, [projectName, settings, idea, scriptData, analysisResult, uploadedVehicleImage]);


  // --- PAUSE/RESUME LOGIC HANDLER ---
  useEffect(() => {
    if (!isAutoGenerating && shouldPauseRef.current) {
        // We paused. Calculate restart point based on progress.
        if (autoStats && autoStats.total > 0) {
             const scenesCompleted = Math.floor(autoStats.completed / 2);
             // Estimate current scene based on start + progress
             const currentSceneEstimate = autoRunStartScene + scenesCompleted;
             
             // Step back 1 scene for context continuity (Start fresh from N-1)
             // But ensure we don't go below 1
             const newStart = Math.max(1, currentSceneEstimate);
             
             setAutoRunStartScene(newStart);
             console.log(`Auto-paused. Calculated resume point: Scene ${newStart} (Progress: ${scenesCompleted} scenes)`);
        }
    }
  }, [isAutoGenerating, autoStats]);

  // --- KEY MANAGEMENT HANDLERS ---

  const handleAddKey = () => {
      if (!newKeyInput.trim()) return;
      const newKeys = [...apiKeys, newKeyInput.trim()];
      setApiKeysState(newKeys);
      setApiKeys(newKeys); // Update Service
      localStorage.setItem(API_KEY_STORAGE_KEY, JSON.stringify(newKeys));
      setNewKeyInput('');
  };

  const handleRemoveKey = (index: number) => {
      const newKeys = apiKeys.filter((_, i) => i !== index);
      setApiKeysState(newKeys);
      setApiKeys(newKeys); // Update Service
      localStorage.setItem(API_KEY_STORAGE_KEY, JSON.stringify(newKeys));
  };


  // --- LIVE SCRIPT EDITING HANDLER ---
  const handleUpdateSceneData = (sceneNumber: number, updates: Partial<SceneData>) => {
      setScriptData(prev => {
          if (!prev) return null;
          return {
              ...prev,
              scenes: prev.scenes.map(s => {
                  if (s.sceneNumber === sceneNumber) {
                      const newStartFrame = updates.startFrame ? { ...s.startFrame, ...updates.startFrame } : s.startFrame;
                      const newEndFrame = updates.endFrame ? { ...s.endFrame, ...updates.endFrame } : s.endFrame;

                      return {
                          ...s,
                          ...updates,
                          startFrame: newStartFrame,
                          endFrame: newEndFrame
                      };
                  }
                  return s;
              })
          };
      });
  };

  // --- Handlers for Analysis ---

  const handleAnalyzeVehicle = async (file: string | null) => {
      if (!idea && !file) return;
      setIsAnalyzing(true);
      try {
          const result = await analyzeVehicle(idea, file);
          setAnalysisResult(result);
      } catch (err: any) {
          console.error(err);
          if (err.message?.includes("No API Key")) {
              setShowKeyModal(true);
          }
          alert("Lỗi khi phân tích xe: " + err.message);
      } finally {
          setIsAnalyzing(false);
      }
  };

  const handleUpdateAnalysisResult = (text: string, lang: 'vi' | 'en') => {
      if (analysisResult) {
          if (lang === 'vi') {
             setAnalysisResult({ ...analysisResult, fullAnalysisTextVi: text });
          } else {
             setAnalysisResult({ ...analysisResult, fullAnalysisTextEn: text });
          }
      }
  };

  // --- Helper to update Header Image State ---
  const updateHeaderImageState = (key: HeaderImageKey, base64: string | undefined, isLoading: boolean) => {
    setScriptData(prev => {
        if (!prev) return null;
        return {
            ...prev,
            headerImages: {
                ...prev.headerImages,
                ...(base64 ? { [key]: base64 } : {})
            },
            isGeneratingHeader: {
                ...prev.isGeneratingHeader,
                [key]: isLoading
            }
        }
    });
  };

  // Safe Prompt Getter with Fallback
  const getSafePrompt = (prompt: string | undefined | null, fallbackContext: string): string => {
      if (prompt && prompt.trim().length > 5) return prompt;
      return `Hyper-realistic cinematic shot of ${fallbackContext}, studio lighting, 8k resolution, highly detailed automotive photography.`;
  };

  const generateAndSaveHeaderImage = async (
    key: HeaderImageKey, 
    prompt: string, 
    referenceImage?: string
  ): Promise<string> => {
      try {
          updateHeaderImageState(key, undefined, true);
          let base64 = "";
          
          if (!prompt) {
              console.warn(`Missing prompt for ${key}, using key as fallback context.`);
              prompt = `Cinematic automotive shot of ${key.replace(/([A-Z])/g, ' $1').trim()}`;
          }

          if (referenceImage) {
              try {
                base64 = await generateImageFromReference(referenceImage, prompt, settings.aspectRatio);
              } catch (refError) {
                console.warn(`Reference generation failed for ${key}, falling back to text-to-image.`, refError);
                base64 = await generateSceneImage(prompt, settings.aspectRatio);
              }
          } else {
              base64 = await generateSceneImage(prompt, settings.aspectRatio);
          }
          
          updateHeaderImageState(key, base64, false);
          return base64;
      } catch (err) {
          console.error(`Error generating ${key}`, err);
          updateHeaderImageState(key, undefined, false);
          throw err;
      }
  };

  const handleGenerateScript = async () => {
    setIsGeneratingScript(true);
    setError(null);
    
    // Check if we are RESUMING
    const isResuming = scriptData && scriptData.scenes.length > 0 && scriptData.scenes.length < settings.sceneCount;

    // If STARTING NEW, clear data. If RESUMING, keep existing data.
    if (!isResuming) {
        setScriptData(null);
        setAutoRunStartScene(1); // Reset auto run cursor
    }

    try {
      const effectiveIdea = idea.trim() 
        ? idea 
        : (analysisResult 
            ? `Restoration of a ${analysisResult.year} ${analysisResult.brand} ${analysisResult.model}` 
            : "");

      const data = await generateRestorationScript(
          effectiveIdea, 
          settings.sceneCount, 
          settings.aspectRatio,
          analysisResult || undefined,
          isResuming ? scriptData : undefined // Pass existing script if resuming
      );
      
      const mergedData: ScriptResponse = {
        ...data,
        vehicleAnalysis: analysisResult || undefined,
        // Ensure header status is init correctly
        isGeneratingHeader: isResuming ? (scriptData?.isGeneratingHeader || {}) : {
          mainCharacter: true,
          workshop: true, 
          initialVehicle: true,
          finalVehicle: false,
          initialPartsEngine: false,
          finalPartsEngine: false,
          initialPartsFrame: false,
          finalPartsFrame: false,
          initialPartsBody: false,
          finalPartsBody: false,
          initialPartsInterior: false,
          finalPartsInterior: false
        }
      };
      
      setScriptData(mergedData);
      setIsGeneratingScript(false); 

      // --- WATERFALL HEADER GENERATION (CHAIN REACTION) ---
      // This ensures references exist before using them.
      if (!isResuming) {
          const vehicleInfo = analysisResult ? `${analysisResult.brand} ${analysisResult.model}` : "Vehicle";

          // 1. Independent Images (Async)
          generateAndSaveHeaderImage('mainCharacter', getSafePrompt(data.mainCharacterPrompt, "Mechanic Portrait")).catch(e => console.error("Char fail", e));
          generateAndSaveHeaderImage('workshop', getSafePrompt(data.workshopPrompt, "Car Workshop")).catch(e => console.error("Workshop fail", e)); 

          // 2. THE SOURCE OF TRUTH: Initial Vehicle
          let initialVehicleImg = "";
          try {
              updateHeaderImageState('initialVehicle', undefined, true);
              if (uploadedVehicleImage) {
                  initialVehicleImg = await generateInitialVehicleFromUpload(uploadedVehicleImage, settings.aspectRatio);
              } else {
                  initialVehicleImg = await generateSceneImage(getSafePrompt(data.initialVehiclePrompt, "Old Rusty Car"), settings.aspectRatio);
              }
              updateHeaderImageState('initialVehicle', initialVehicleImg, false);
          } catch (e) {
              console.error("Initial Vehicle Failed", e);
              updateHeaderImageState('initialVehicle', undefined, false);
              return; // Stop chain if root fails
          }

          if (initialVehicleImg) {
              // 3. THE TARGET: Final Vehicle (Derived from Initial)
              try {
                  const repairPrompt = `${getSafePrompt(data.finalVehiclePrompt, `Restored ${vehicleInfo}`)}. REPAIR DAMAGE. 95% NEW CONDITION. IMPORTANT: KEEP ORIGINAL PAINT COLOR AND TEXTURE TYPE. Preserve original body geometry.`;
                  await generateAndSaveHeaderImage('finalVehicle', repairPrompt, initialVehicleImg);
              } catch (e) { console.error("Final Vehicle Failed", e); }

              // 4. THE ASSEMBLY LINES (Old -> New)
              const runPartLine = async (
                  initKey: HeaderImageKey, 
                  finalKey: HeaderImageKey, 
                  initPrompt: string, 
                  finalPrompt: string
              ) => {
                  let oldPartImg = "";
                  
                  // A. Old Part (Derived from Initial Vehicle) - NEW: WIDE ANGLE VIEW
                  try {
                      // Determine specific View Angle based on part type to avoid "Screw Zoom"
                      let viewAnglePrompt = "";
                      if (initKey.includes('Engine')) viewAnglePrompt = "OPEN HOOD SHOT. Full view of the engine bay. Wide angle. Show entire block and components.";
                      else if (initKey.includes('Interior')) viewAnglePrompt = "WIDE ANGLE INTERIOR SHOT. View from driver's door. Show full dashboard, steering wheel and seats.";
                      else if (initKey.includes('Frame')) viewAnglePrompt = "CHASSIS VIEW. Remove body panels. Show the full metal frame structure. Isolated.";
                      else if (initKey.includes('Body')) viewAnglePrompt = "EXTERIOR BODY SHELL. Show the full car body shape.";
                      else viewAnglePrompt = "FULL COMPONENT VIEW. Wide angle.";

                      const macroPrompt = `${getSafePrompt(initPrompt, `Old ${initKey}`)}. ${viewAnglePrompt} Dirty, rusty, old condition.`;
                      oldPartImg = await generateAndSaveHeaderImage(initKey, macroPrompt, initialVehicleImg);
                  } catch (e) {
                      console.warn(`${initKey} failed to gen from ref, falling back to text`);
                      // Fallback
                      try {
                          oldPartImg = await generateAndSaveHeaderImage(initKey, initPrompt, undefined);
                      } catch (e2) { console.error(`${initKey} fallback failed`, e2); }
                  }

                  // B. New Part (Derived from Old Part) - NEW: SPECIFIC REPAIR LOGIC
                  if (oldPartImg) {
                      try {
                          // Define Repair Logic based on part type
                          let repairTypePrompt = "";
                          if (finalKey.includes('Body') || finalKey.includes('Frame')) {
                              repairTypePrompt = "RESTORE GEOMETRY. REPAIR ALL DENTS, CRACKS, AND BENDS. Straighten the metal. Make surface perfect and smooth.";
                          } else {
                              repairTypePrompt = "DEEP CLEAN & REFURBISH. Remove rust and dirt. Replace broken rubber/plastic.";
                          }

                          const restorePartPrompt = `${getSafePrompt(finalPrompt, `Restored ${finalKey}`)}. ${repairTypePrompt} 95% NEW CONDITION. Keep original Paint Color.`;
                          await generateAndSaveHeaderImage(finalKey, restorePartPrompt, oldPartImg);
                      } catch (e) {
                          console.error(`${finalKey} failed`, e);
                      }
                  } else {
                       // Last resort fallback
                       await generateAndSaveHeaderImage(finalKey, finalPrompt, undefined).catch(e => console.error(e));
                  }
              };

              // Execute Part Lines concurrently (they are independent of each other, but dependent on Initial Vehicle)
              runPartLine('initialPartsEngine', 'finalPartsEngine', data.initialPartsEnginePrompt, data.finalPartsEnginePrompt);
              runPartLine('initialPartsFrame', 'finalPartsFrame', data.initialPartsFramePrompt, data.finalPartsFramePrompt);
              runPartLine('initialPartsBody', 'finalPartsBody', data.initialPartsBodyPrompt, data.finalPartsBodyPrompt);
              runPartLine('initialPartsInterior', 'finalPartsInterior', data.initialPartsInteriorPrompt, data.finalPartsInteriorPrompt);
          }
      }

    } catch (err: any) {
      console.error(err);
      if (err.message?.includes("No API Key")) {
          setShowKeyModal(true);
      }
      
      setError("Quá trình bị gián đoạn. " + err.message);
      setIsGeneratingScript(false);
    }
  };

  const handleRetryHeaderImage = (key: HeaderImageKey, prompt: string) => {
    // Logic for Manual Retry should mirror the main generation logic
    let referenceKey: HeaderImageKey | undefined;

    // Chain Logic Definition
    if (key === 'finalVehicle') referenceKey = 'initialVehicle';
    if (key === 'initialPartsEngine') referenceKey = 'initialVehicle';
    if (key === 'initialPartsFrame') referenceKey = 'initialVehicle';
    if (key === 'initialPartsBody') referenceKey = 'initialVehicle';
    if (key === 'initialPartsInterior') referenceKey = 'initialVehicle';
    
    if (key === 'finalPartsEngine') referenceKey = 'initialPartsEngine';
    if (key === 'finalPartsFrame') referenceKey = 'initialPartsFrame';
    if (key === 'finalPartsBody') referenceKey = 'initialPartsBody';
    if (key === 'finalPartsInterior') referenceKey = 'initialPartsInterior';

    const referenceImage = referenceKey ? scriptData?.headerImages?.[referenceKey] : undefined;
    
    if (key === 'initialVehicle' && uploadedVehicleImage) {
         updateHeaderImageState(key, undefined, true);
         generateInitialVehicleFromUpload(uploadedVehicleImage, settings.aspectRatio)
            .then(img => updateHeaderImageState(key, img, false))
            .catch(() => generateAndSaveHeaderImage(key, prompt)); 
         return;
    }

    generateAndSaveHeaderImage(key, getSafePrompt(prompt, key), referenceImage);
  }

  // --- AUTO GENERATION LOGIC ---

  const getSourceImageForAuto = (sourceTag: string, headerImages: any, prevSceneEndImage?: string): string | undefined => {
       if (sourceTag === 'PREV_SCENE') {
           return prevSceneEndImage;
       } else if (sourceTag && sourceTag.startsWith('REF_')) {
           const keyMap: Record<string, HeaderImageKey> = {
               'REF_WORKSHOP': 'workshop',
               'REF_INITIAL_VEHICLE': 'initialVehicle',
               'REF_FINAL_VEHICLE': 'finalVehicle',
               'REF_INITIAL_ENGINE': 'initialPartsEngine',
               'REF_FINAL_ENGINE': 'finalPartsEngine',
               'REF_INITIAL_FRAME': 'initialPartsFrame',
               'REF_FINAL_FRAME': 'finalPartsFrame',
               'REF_INITIAL_BODY': 'initialPartsBody',
               'REF_FINAL_BODY': 'finalPartsBody',
               'REF_INITIAL_INTERIOR': 'initialPartsInterior',
               'REF_FINAL_INTERIOR': 'finalPartsInterior',
           };
           const headerKey = keyMap[sourceTag];
           return headerKey ? headerImages?.[headerKey] : undefined;
       }
       return undefined;
   };

  const updateSceneImageState = (sceneNumber: number, type: 'start' | 'end', isLoading: boolean, imageData?: string) => {
      setScriptData(prev => {
          if (!prev) return null;
          return {
              ...prev,
              scenes: prev.scenes.map(s => {
                  if (s.sceneNumber === sceneNumber) {
                      return {
                          ...s,
                          isGeneratingImage: { ...s.isGeneratingImage, [type]: isLoading },
                          imageData: imageData ? { ...s.imageData, [type]: imageData } : s.imageData
                      };
                  }
                  return s;
              })
          };
      });
  };

  const generateWithRetryStrategy = async (
    operation: () => Promise<string>,
    retries = 3
  ): Promise<string> => {
    let lastError;
    for (let i = 0; i < retries; i++) {
        try {
            return await operation();
        } catch (err) {
            lastError = err;
            console.warn(`Attempt ${i + 1} failed. Retrying...`, err);
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
    throw lastError;
  };

  const handleAutoGenerateAll = async () => {
    if (!scriptData || !scriptData.headerImages) return;

    // --- PAUSE LOGIC ---
    if (isAutoGenerating) {
        shouldPauseRef.current = true;
        return;
    }

    // --- SAFETY LOCK: Prevent Auto Run if Header Images are still generating ---
    const isHeaderGenerating = Object.values(scriptData.isGeneratingHeader || {}).some(v => v);
    if (isHeaderGenerating) {
        alert("Vui lòng đợi quá trình tạo Bộ ảnh gốc (Header Images) hoàn tất trước khi chạy Auto Run để đảm bảo tính đồng nhất.");
        return;
    }

    // --- RESUME/START LOGIC ---
    shouldPauseRef.current = false;
    setIsAutoGenerating(true);
    
    // Select ALL scenes from N, force regeneration (ignore existing images)
    const scenesToProcess = scriptData.scenes.filter(s => 
        s.sceneNumber >= autoRunStartScene
    );

    if (scenesToProcess.length === 0) {
        alert("Không còn cảnh nào để chạy (từ cảnh " + autoRunStartScene + ")!");
        setIsAutoGenerating(false);
        return;
    }

    // STATS UPDATE: Calculate total operations based on forced run (Start + End for all scenes)
    const totalOps = scenesToProcess.length * 2;
    
    setAutoStats({ completed: 0, total: totalOps, errors: 0, errorLog: [] });

    console.log(`🚀 AUTO RUN: Starting from Scene ${autoRunStartScene} SEQUENTIALLY. Force Regenerate: ON.`);

    const updateSceneError = (sceneNumber: number, type: 'start' | 'end', errorMessage?: string) => {
        setScriptData(prev => {
            if (!prev) return null;
            return {
                ...prev,
                scenes: prev.scenes.map(s => {
                    if (s.sceneNumber === sceneNumber) {
                        return {
                            ...s,
                            error: errorMessage ? { ...s.error, [type]: errorMessage } : (
                                s.error ? { ...s.error, [type]: undefined } : undefined
                            )
                        };
                    }
                    return s;
                })
            };
        });
    };

    // 🔥 CACHE POPULATION STRATEGY: 
    // Only pre-populate cache with images from scenes BEFORE the start point.
    // Scenes included in the run (>= start) start with EMPTY cache to enforce regeneration and new context flow.
    const runImageCache: Record<string, string> = {};
    scriptData.scenes.forEach(s => {
        if (s.sceneNumber < autoRunStartScene) {
             if (s.imageData?.start) runImageCache[`${s.sceneNumber}_start`] = s.imageData.start;
             if (s.imageData?.end) runImageCache[`${s.sceneNumber}_end`] = s.imageData.end;
        }
    });

    // 🔥 SEQUENTIAL PROCESSING LOOP (Forcing one by one) 🔥
    for (const scene of scenesToProcess) {
        // --- CHECK PAUSE 1: Before Start Frame ---
        if (shouldPauseRef.current) {
            console.log("Auto Run Paused by User (Before Start Frame)");
            break;
        }

        // --- 1. START FRAME ---
        let startImg = ""; // Ensure we don't pick up old data for current scene

        updateSceneImageState(scene.sceneNumber, 'start', true);
        updateSceneError(scene.sceneNumber, 'start', undefined);

        try {
            let sourceImg = getSourceImageForAuto(scene.startFrame.imageInputSource, scriptData.headerImages, undefined); 

            // Strict logic for Scene 1
            if (scene.sceneNumber === 1) {
                sourceImg = scriptData.headerImages.initialVehicle;
            }

            // Sequential dependency: Look up in LOCAL cache (which is updated sequentially)
            if (scene.sceneNumber > 1 && scene.startFrame.imageInputSource === 'PREV_SCENE') {
                sourceImg = runImageCache[`${scene.sceneNumber - 1}_end`];
            }

            let promptToUse = scene.startFrame.imagePrompt;
            if (scene.sceneNumber === 1 && scriptData.vehicleAnalysis?.visualCondition) {
                const condition = scriptData.vehicleAnalysis.visualCondition;
                promptToUse = `${scene.startFrame.imagePrompt}. CONDITION: ${condition}. CRITICAL: RAW PHOTO. DO NOT REPAIR. DO NOT CLEAN. KEEP EXISTING DAMAGE 1:1. PRESERVE RUST/DIRT/DENTS.`;
            }

            if (sourceImg) {
                    startImg = await generateWithRetryStrategy(() => 
                    generateImageFromReference(sourceImg!, promptToUse, settings.aspectRatio)
                );
            } else {
                startImg = await generateWithRetryStrategy(() => 
                    generateSceneImage(promptToUse, settings.aspectRatio)
                );
            }

            // Update Cache & State
            runImageCache[`${scene.sceneNumber}_start`] = startImg;
            updateSceneImageState(scene.sceneNumber, 'start', false, startImg);
            setAutoStats(prev => prev ? ({ ...prev, completed: prev.completed + 1 }) : null);

        } catch (err: any) {
            console.error(`Scene ${scene.sceneNumber} Start Failed`, err);
            updateSceneError(scene.sceneNumber, 'start', err.message || "Failed");
            updateSceneImageState(scene.sceneNumber, 'start', false);
            setAutoStats(prev => prev ? ({ ...prev, errors: prev.errors + 1, errorLog: [...prev.errorLog, `Scene ${scene.sceneNumber} Start: ${err.message}`] }) : null);
            // If start frame fails, we usually can't continue continuity for this scene properly.
            // But we will try End Frame using header reference as fallback if possible, or just break.
            // Breaking here to avoid cascading errors.
            break; 
        }

        // --- CHECK PAUSE 2: Before End Frame ---
        if (shouldPauseRef.current) {
            console.log("Auto Run Paused by User (Before End Frame)");
            break;
        }

        // --- 2. END FRAME ---
        let endImg = "";
        updateSceneImageState(scene.sceneNumber, 'end', true);
        updateSceneError(scene.sceneNumber, 'end', undefined);

        try {
            let refImg = startImg; // Use the just-generated start image

            // Fallback only allowed for generic scenes
            if (!refImg && scene.sceneNumber <= 1) {
                refImg = scriptData.headerImages.initialVehicle;
            }

            if (refImg) {
                endImg = await generateWithRetryStrategy(() => 
                    generateImageFromReference(refImg!, scene.endFrame.imagePrompt, settings.aspectRatio)
                );
            } else {
                endImg = await generateWithRetryStrategy(() => 
                    generateSceneImage(scene.endFrame.imagePrompt, settings.aspectRatio)
                );
            }

            // Update Cache & State
            runImageCache[`${scene.sceneNumber}_end`] = endImg;
            updateSceneImageState(scene.sceneNumber, 'end', false, endImg);
            setAutoStats(prev => prev ? ({ ...prev, completed: prev.completed + 1 }) : null);

        } catch (err: any) {
            console.error(`Scene ${scene.sceneNumber} End Failed`, err);
            updateSceneError(scene.sceneNumber, 'end', err.message || "Failed");
            updateSceneImageState(scene.sceneNumber, 'end', false);
            setAutoStats(prev => prev ? ({ ...prev, errors: prev.errors + 1, errorLog: [...prev.errorLog, `Scene ${scene.sceneNumber} End: ${err.message}`] }) : null);
            break; // Stop on error
        }
    }

    setIsAutoGenerating(false);
  };

  const handleGenerateImage = async (sceneNumber: number, type: 'start' | 'end', prompt: string) => {
    if (!scriptData) return;

    setScriptData(prev => {
        if (!prev) return null;
        return {
            ...prev,
            scenes: prev.scenes.map(s => {
                if (s.sceneNumber === sceneNumber) {
                    return {
                        ...s,
                        isGeneratingImage: {
                            ...s.isGeneratingImage,
                            [type]: true
                        },
                        error: s.error ? { ...s.error, [type]: undefined } : undefined 
                    };
                }
                return s;
            })
        };
    });

    try {
        let base64Image = "";
        let sourceImage = "";
        
        if (type === 'start') {
            if (sceneNumber === 1 && scriptData.headerImages?.initialVehicle) {
                sourceImage = scriptData.headerImages.initialVehicle;
            } else {
                const scene = scriptData.scenes.find(s => s.sceneNumber === sceneNumber);
                const sourceTag = scene?.startFrame.imageInputSource;
                if (sourceTag === 'PREV_SCENE') {
                    const prevScene = scriptData.scenes.find(s => s.sceneNumber === sceneNumber - 1);
                    if (prevScene?.imageData?.end) {
                        sourceImage = prevScene.imageData.end;
                    }
                } else if (sourceTag) {
                     sourceImage = getSourceImageForAuto(sourceTag, scriptData.headerImages, undefined);
                }
            }
        } else {
             const scene = scriptData.scenes.find(s => s.sceneNumber === sceneNumber);
             if (scene?.imageData?.start) {
                 sourceImage = scene.imageData.start;
             }
        }

        // 🔥 STATE LOCK FOR SCENE 1 (MANUAL CLICK) 🔥
        let finalPrompt = prompt;
        if (sceneNumber === 1 && type === 'start' && scriptData.vehicleAnalysis?.visualCondition) {
             const condition = scriptData.vehicleAnalysis.visualCondition;
             finalPrompt = `${prompt}. CONDITION: ${condition}. CRITICAL: RAW PHOTO. DO NOT REPAIR. DO NOT CLEAN. Keep exact RUST, DENTS, SCRATCHES from reference. 1:1 Geometry Copy. Raw aesthetic.`;
        }

        if (sourceImage) {
            base64Image = await generateImageFromReference(sourceImage, finalPrompt, settings.aspectRatio);
        } else {
            base64Image = await generateSceneImage(finalPrompt, settings.aspectRatio);
        }

        updateSceneImageState(sceneNumber, type, false, base64Image);

    } catch (err) {
        console.error(err);
        updateSceneImageState(sceneNumber, type, false);
        const message = (err as Error).message;
        
        setScriptData(prev => {
            if (!prev) return null;
            return {
                ...prev,
                scenes: prev.scenes.map(s => {
                    if (s.sceneNumber === sceneNumber) {
                        return {
                            ...s,
                            error: { ...s.error, [type]: message }
                        };
                    }
                    return s;
                })
            };
        });

        if (message.includes("No API Key")) {
            setShowKeyModal(true);
        }
    }
  };

  const handleDownloadAllImages = async () => {
      if (!scriptData) return;
      setIsDownloadingAll(true);

      const zip = new JSZip();
      const folderName = projectName.replace(/\s+/g, '_') + '_Images';
      const imgFolder = zip.folder(folderName);
      
      let count = 0;

      if (scriptData.headerImages) {
          Object.entries(scriptData.headerImages).forEach(([key, base64]) => {
              if (base64) {
                   const cleanBase64 = (base64 as string).replace(/^data:image\/\w+;base64,/, "");
                   imgFolder?.file(`Header_${key}.png`, cleanBase64, { base64: true });
                   count++;
              }
          });
      }

      scriptData.scenes.forEach(scene => {
          if (scene.imageData?.start) {
              const cleanBase64 = scene.imageData.start.replace(/^data:image\/\w+;base64,/, "");
              imgFolder?.file(`Scene_${scene.sceneNumber}_Start.png`, cleanBase64, { base64: true });
              count++;
          }
          if (scene.imageData?.end) {
              const cleanBase64 = scene.imageData.end.replace(/^data:image\/\w+;base64,/, "");
              imgFolder?.file(`Scene_${scene.sceneNumber}_End.png`, cleanBase64, { base64: true });
              count++;
          }
      });

      if (count === 0) {
          alert("Không có hình ảnh nào để tải xuống.");
          setIsDownloadingAll(false);
          return;
      }

      try {
          const content = await zip.generateAsync({ type: "blob" });
          const url = URL.createObjectURL(content);
          const link = document.createElement('a');
          link.href = url;
          link.download = `${folderName}.zip`;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
      } catch (err) {
          console.error("Zip generation failed", err);
          alert("Lỗi khi nén file: " + (err as Error).message);
      } finally {
          setIsDownloadingAll(false);
      }
  };

  const handleExportVeoPrompts = () => {
    if (!scriptData) return;
    let fileContent = "";
    scriptData.scenes.forEach(scene => {
        const title = `Scene ${scene.sceneNumber}`;
        const content = scene.veoPromptEn || scene.veoPrompt || "(No Veo prompt available)";
        fileContent += `${title}\n${content}\n====\n`;
    });
    const blob = new Blob([fileContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${projectName.replace(/\s+/g, '_')}_Veo_Prompts_EN.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleSaveProject = () => {
      const projectData: ProjectData = {
          version: 1,
          timestamp: Date.now(),
          projectName,
          settings,
          idea,
          scriptData,
          analysisResult,
          uploadedVehicleImage
      };
      const blob = new Blob([JSON.stringify(projectData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${projectName.replace(/\s+/g, '_')}_restore_project.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
  };

  const handleLoadProjectClick = () => {
      projectFileInputRef.current?.click();
  };

  const handleLoadProjectFile = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
          try {
              const json = JSON.parse(event.target?.result as string) as ProjectData;
              if (json.version !== 1) {
                  alert("Phiên bản file dự án không tương thích.");
                  return;
              }
              setProjectName(json.projectName || 'Untitled');
              setSettings(json.settings);
              setIdea(json.idea);
              setAnalysisResult(json.analysisResult);
              setUploadedVehicleImage(json.uploadedVehicleImage);
              setScriptData(json.scriptData);
              setAutoRunStartScene(1); // Reset auto run on load
              alert("Đã tải dự án thành công!");
          } catch (err) {
              console.error("Load error", err);
              alert("Lỗi khi đọc file dự án. File có thể bị hỏng.");
          } finally {
              if (projectFileInputRef.current) {
                  projectFileInputRef.current.value = '';
              }
          }
      };
      reader.readAsText(file);
  };

  const handleNewProject = () => {
      if (window.confirm("Tạo dự án mới sẽ xóa toàn bộ dữ liệu hiện tại chưa lưu. Bạn có chắc chắn không?")) {
          setProjectName('Untitled Project');
          setIdea('');
          setScriptData(null);
          setAnalysisResult(null);
          setUploadedVehicleImage(null);
          setAutoRunStartScene(1);
          localStorage.removeItem(LOCAL_STORAGE_KEY);
          setError(null);
      }
  };

  const handleDeleteImage = (key: HeaderImageKey) => {
    if (window.confirm("Bạn có chắc chắn muốn xóa hình ảnh này không?")) {
        setScriptData(prev => {
            if (!prev) return null;
            return {
                ...prev,
                headerImages: {
                    ...prev.headerImages,
                    [key]: undefined
                }
            }
        });
    }
  };

  const handleDownloadUrl = (url: string, filename: string) => {
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
  };

  const handleUploadHeaderImage = (key: HeaderImageKey, file: File) => {
      const reader = new FileReader();
      reader.onloadend = () => {
          const base64String = reader.result as string;
          setScriptData(prev => {
            if (!prev) return null;
            return {
                ...prev,
                headerImages: {
                    ...prev.headerImages,
                    [key]: base64String
                }
            }
        });
      };
      reader.readAsDataURL(file);
  };

  const openHeaderEditModal = (key: HeaderImageKey) => {
      setEditTarget({ type: 'header', key });
      setEditPrompt('');
  };

  const openSceneEditModal = (sceneNumber: number, frameType: 'start' | 'end') => {
      setEditTarget({ type: 'scene', sceneNumber, frameType });
      setEditPrompt('');
  }

  const submitEditImage = async () => {
      if (!editTarget || !scriptData || !editPrompt.trim()) return;

      setIsProcessingEdit(true);
      try {
          if (editTarget.type === 'header') {
              const originalImage = scriptData.headerImages?.[editTarget.key];
              if (!originalImage) return;
              const newImage = await editGeneratedImage(originalImage, editPrompt, settings.aspectRatio);
              setScriptData(prev => {
                  if(!prev) return null;
                  return {
                      ...prev,
                      headerImages: {
                          ...prev.headerImages,
                          [editTarget.key]: newImage
                      }
                  }
              });
          } else {
              const sceneIndex = scriptData.scenes.findIndex(s => s.sceneNumber === editTarget.sceneNumber);
              if (sceneIndex === -1) return;
              const scene = scriptData.scenes[sceneIndex];
              const originalImage = scene.imageData?.[editTarget.frameType];
              if (!originalImage) return;
              const newImage = await editGeneratedImage(originalImage, editPrompt, settings.aspectRatio);
              setScriptData(prev => {
                if (!prev) return null;
                const newScenes = prev.scenes.map(s => {
                    if (s.sceneNumber === editTarget.sceneNumber) {
                         return {
                             ...s,
                             imageData: {
                                 ...s.imageData,
                                 [editTarget.frameType]: newImage
                             }
                         };
                    }
                    return s;
                });
                return { ...prev, scenes: newScenes };
              });
          }
          setEditTarget(null);
          setEditPrompt('');
      } catch (err: any) {
          alert("Lỗi khi chỉnh sửa ảnh: " + err.message);
      } finally {
          setIsProcessingEdit(false);
      }
  };

  const getAspectRatioClass = () => {
    switch (settings.aspectRatio) {
      case AspectRatio.Square: return 'aspect-square';
      case AspectRatio.Portrait: return 'aspect-[9/16]';
      case AspectRatio.Landscape: return 'aspect-video';
      default: return 'aspect-video';
    }
  };

  const renderScenes = () => {
    if (!scriptData || !scriptData.scenes) return null;
    return (
        <div className="space-y-12">
            {scriptData.scenes.map((scene, index) => (
                <SceneView
                    key={scene.sceneNumber}
                    scene={scene}
                    aspectRatio={settings.aspectRatio}
                    onGenerateImage={handleGenerateImage}
                    onPreview={(url) => setPreviewImage(url)}
                    onEdit={openSceneEditModal}
                    onDownload={handleDownloadUrl}
                    isFirstScene={index === 0}
                    language={displayLanguage}
                    onUpdate={(updates) => handleUpdateSceneData(scene.sceneNumber, updates)}
                />
            ))}
        </div>
    );
  };

  const disableActions = isGeneratingScript || isAutoGenerating || isDownloadingAll;

  // Determine if we are in RESUME mode
  const isResumeMode = scriptData && scriptData.scenes.length > 0 && scriptData.scenes.length < settings.sceneCount;

  // Determine if Headers are being generated (to disable Auto Run)
  const isGeneratingHeaders = scriptData?.isGeneratingHeader ? Object.values(scriptData.isGeneratingHeader).some(v => v) : false;

  return (
    <div className="flex h-screen w-screen overflow-hidden font-sans">
      <div className="w-1/3 min-w-[350px] max-w-[450px] h-full shadow-[5px_0_30px_rgba(0,0,0,0.8)] z-20">
        <SettingsPanel 
          settings={settings}
          onSettingsChange={setSettings}
          idea={idea}
          onIdeaChange={setIdea}
          onGenerate={handleGenerateScript}
          isGenerating={isGeneratingScript}
          onAnalyze={handleAnalyzeVehicle}
          isAnalyzing={isAnalyzing}
          analysisResult={analysisResult}
          onUpdateAnalysis={handleUpdateAnalysisResult}
          uploadedImage={uploadedVehicleImage}
          onUploadImage={setUploadedVehicleImage}
          onPreviewImage={setPreviewImage}
        />
        
        {/* RESUME INDICATOR IN SETTINGS */}
        {isResumeMode && !isGeneratingScript && (
             <div className="mx-6 mt-2 bg-blue-900/40 border border-blue-500/50 p-2 rounded flex items-center gap-2 text-blue-200 text-xs animate-pulse">
                <FastForward size={16} />
                <span>Kịch bản đang dang dở ({scriptData.scenes.length}/{settings.sceneCount}). Nhấn nút để viết tiếp!</span>
             </div>
        )}
      </div>

      <div className="flex-1 h-full bg-[url('https://www.transparenttextures.com/patterns/black-linen.png')] bg-luxury-black overflow-y-auto relative flex flex-col">
        <div className="bg-luxury-black/90 border-b border-gold-800/50 p-4 sticky top-0 z-30 backdrop-blur-md flex justify-between items-center shadow-lg">
            <div className="flex items-center gap-4 flex-1">
                <input 
                    type="text" 
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="Tên dự án..."
                    className="bg-transparent border-b border-gold-700/50 text-gold-400 font-serif text-lg focus:border-gold-500 outline-none w-full max-w-xs placeholder-gold-800 hidden md:block"
                />
            </div>
            
            <div className="flex items-center gap-2">
                {scriptData && (
                    <div className="flex items-center gap-2 mr-4 border-r border-gold-800 pr-4">
                        <div className="flex flex-col items-end gap-1">
                             <div className="flex items-center gap-1 bg-gray-900/80 rounded border border-gold-900/50 p-0.5 shadow-inner">
                                <span className="text-[9px] text-gold-600/70 pl-2 uppercase font-bold tracking-wider">From Scene:</span>
                                <input
                                    type="number"
                                    min={1}
                                    max={settings.sceneCount}
                                    value={autoRunStartScene}
                                    onChange={(e) => {
                                        const val = parseInt(e.target.value);
                                        if (!isNaN(val) && val > 0) setAutoRunStartScene(val);
                                    }}
                                    disabled={isAutoGenerating}
                                    className="w-8 bg-transparent text-gold-400 text-[10px] font-bold text-center focus:outline-none focus:text-gold-300 disabled:opacity-50"
                                />
                                <div className="w-[1px] h-3 bg-gold-900/50 mx-1"></div>
                                <button 
                                    onClick={handleAutoGenerateAll}
                                    disabled={isDownloadingAll || isGeneratingHeaders}
                                    className={`px-3 py-1.5 rounded font-bold text-[10px] uppercase tracking-wide flex items-center gap-2 shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed min-w-[80px] justify-center ${isAutoGenerating ? 'bg-gold-800 text-gold-400 hover:bg-gold-700' : (isGeneratingHeaders ? 'bg-gray-700 text-gray-500' : 'bg-gold-600 hover:bg-gold-500 text-black')}`}
                                    title={isGeneratingHeaders ? "Đang tạo ảnh Header. Vui lòng đợi..." : (isAutoGenerating ? "Tạm dừng" : "Chạy tự động")}
                                >
                                    {isAutoGenerating ? <Pause size={10} fill="currentColor" /> : (isGeneratingHeaders ? <Loader2 className="animate-spin" size={10}/> : <Play size={10} fill="currentColor"/>)}
                                    {isAutoGenerating ? 'PAUSE' : (isGeneratingHeaders ? 'WAITING' : 'RUN')}
                                </button>
                             </div>
                            
                            {autoStats && (
                                <div className="flex items-center gap-2 text-[9px]">
                                    <div className="w-24 h-1 bg-gray-800 rounded-full overflow-hidden">
                                        <div 
                                            className={`h-full transition-all duration-300 ${autoStats.errors > 0 ? 'bg-red-500' : 'bg-gold-500 shadow-[0_0_10px_#D4AF37]'}`}
                                            style={{width: `${(autoStats.completed / autoStats.total) * 100}%`}}
                                        ></div>
                                    </div>
                                    <span className="text-gray-400">{autoStats.completed}/{autoStats.total}</span>
                                    {autoStats.errors > 0 && (
                                        <span className="text-red-500 font-bold ml-1 flex items-center gap-0.5" title={autoStats.errorLog.join('\n')}>
                                            <AlertTriangle size={8} /> {autoStats.errors} Lỗi
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>

                        <button 
                            onClick={handleDownloadAllImages}
                            disabled={disableActions}
                            className="bg-gray-800 border border-gold-700/30 hover:bg-gray-700 text-gold-400 px-3 py-1.5 rounded font-bold text-[10px] uppercase tracking-wide flex items-center gap-2 shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                            title={displayLanguage === 'vi' ? 'Tải tất cả ảnh' : 'Download All Images'}
                        >
                            {isDownloadingAll ? <Loader2 className="animate-spin" size={12} /> : <FolderDown size={12} />}
                            <span className="hidden xl:inline">DOWNLOAD</span>
                        </button>

                         <button 
                            onClick={handleExportVeoPrompts}
                            disabled={disableActions}
                            className="bg-gray-800 border border-gold-700/30 hover:bg-gray-700 text-gold-400 px-3 py-1.5 rounded font-bold text-[10px] uppercase tracking-wide flex items-center gap-2 shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                            title="Export Veo Prompts (.txt)"
                        >
                            <FileText size={12} />
                            <span className="hidden xl:inline">EXPORT VEO</span>
                        </button>

                         <div className="flex bg-gold-900/40 rounded-full border border-gold-700 p-0.5 ml-1">
                            <button onClick={() => setDisplayLanguage('vi')} className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all ${displayLanguage === 'vi' ? 'bg-gold-500 text-black' : 'text-gold-500 hover:text-gold-300'}`}>VI</button>
                            <button onClick={() => setDisplayLanguage('en')} className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all ${displayLanguage === 'en' ? 'bg-gold-500 text-black' : 'text-gold-500 hover:text-gold-300'}`}>EN</button>
                        </div>
                    </div>
                )}

                <button 
                    onClick={() => setShowKeyModal(true)}
                    className="flex items-center gap-2 px-3 py-1.5 bg-gray-800/50 text-gold-500 border border-gold-900 rounded text-xs hover:bg-gold-900/50 transition-all mr-2"
                    title="Quản lý API Key"
                >
                    <Key size={14} /> <span className="hidden xl:inline">KEYS</span>
                </button>

                <button 
                    onClick={handleNewProject}
                    disabled={disableActions}
                    className="flex items-center gap-2 px-3 py-1.5 bg-gray-800 text-gray-300 rounded text-xs hover:bg-gray-700 transition-all disabled:opacity-50"
                    title="Tạo mới"
                >
                    <FilePlus size={14} />
                </button>
                <button 
                    onClick={handleLoadProjectClick}
                    disabled={disableActions}
                    className="flex items-center gap-2 px-3 py-1.5 bg-gray-800 text-gray-300 rounded text-xs hover:bg-gray-700 transition-all disabled:opacity-50"
                    title="Tải lên"
                >
                    <FolderOpen size={14} />
                </button>
                <input 
                    type="file" 
                    ref={projectFileInputRef} 
                    onChange={handleLoadProjectFile} 
                    accept=".json" 
                    className="hidden" 
                />
                <button 
                    onClick={handleSaveProject}
                    disabled={disableActions || !scriptData}
                    className="flex items-center gap-2 px-3 py-1.5 bg-gold-600 text-black font-bold rounded text-xs hover:bg-gold-500 transition-all disabled:opacity-50"
                    title="Lưu dự án"
                >
                    <Save size={14} /> <span className="hidden xl:inline">LƯU</span>
                </button>
            </div>
        </div>

        <div className="p-8 relative flex-1">
            <div className="absolute inset-6 border border-gold-700/20 pointer-events-none rounded-xl"></div>
            <div className="absolute inset-7 border border-gold-700/10 pointer-events-none rounded-lg"></div>

            <div className="max-w-7xl mx-auto relative z-10 pl-4 pr-4 pb-20">
            
            <div className="flex items-center justify-between mb-8 border-b border-gold-800 pb-4">
                <div className="flex items-center gap-4">
                    <ScrollText className="text-gold-500" />
                    <h2 className="text-2xl font-serif text-gold-400 tracking-widest uppercase">
                        {displayLanguage === 'vi' ? 'Kịch Bản Chi Tiết' : 'Detailed Script'}
                    </h2>
                </div>
            </div>

            {error && <div className="bg-red-900/20 border border-red-500 text-red-400 p-4 rounded mb-6 text-center">{error}</div>}

            {!scriptData && !isGeneratingScript && (
                <div className="h-[60vh] flex flex-col items-center justify-center text-gray-600 gap-4">
                <Sparkles size={48} className="opacity-20" />
                <p className="text-lg font-serif">Hãy nhập ý tưởng và nhấn "TẠO KỊCH BẢN" để bắt đầu</p>
                </div>
            )}

            {isGeneratingScript && (
                <div className="h-[60vh] flex flex-col items-center justify-center text-gold-500 gap-6">
                    <div className="relative w-16 h-16">
                        <div className="absolute inset-0 border-t-2 border-gold-500 rounded-full animate-spin"></div>
                        <div className="absolute inset-2 border-r-2 border-gold-700 rounded-full animate-spin animation-delay-200"></div>
                    </div>
                    <p className="font-serif animate-pulse tracking-widest uppercase">
                        {isResumeMode ? 'ĐANG VIẾT TIẾP KỊCH BẢN (RESUMING)...' : 'ĐANG PHÂN TÍCH QUY TRÌNH & VIẾT KỊCH BẢN...'}
                    </p>
                </div>
            )}

            {scriptData && (
                <div className="space-y-8 animate-fade-in-up">
                    <div className="bg-black/80 p-6 rounded-lg border border-gold-800/50 mb-10 shadow-lg relative overflow-hidden">
                        <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-gold-600 to-transparent"></div>
                        <h1 className="text-3xl font-serif text-gold-400 mb-8 text-center uppercase tracking-wide drop-shadow-md">
                            {displayLanguage === 'vi' ? scriptData.titleVi : scriptData.titleEn}
                        </h1>
                        
                        <div className="flex flex-col lg:flex-row justify-center gap-8 mb-10">
                        <div className="flex-1 max-w-sm">
                            <HeaderImageCard 
                                title={displayLanguage === 'vi' ? "Người thợ (Nhân vật)" : "Hero Mechanic"}
                                description={scriptData.mainCharacterPrompt}
                                imageSrc={scriptData.headerImages?.mainCharacter}
                                isLoading={!!scriptData.isGeneratingHeader?.mainCharacter}
                                aspectRatioClass={getAspectRatioClass()}
                                onRetry={() => handleRetryHeaderImage('mainCharacter', scriptData.mainCharacterPrompt)}
                                onDelete={() => handleDeleteImage('mainCharacter')}
                                onDownload={() => scriptData.headerImages?.mainCharacter && handleDownloadUrl(scriptData.headerImages.mainCharacter, 'main_character.png')}
                                onPreview={() => setPreviewImage(scriptData.headerImages?.mainCharacter || null)}
                                onEdit={() => openHeaderEditModal('mainCharacter')}
                                onUpload={(file) => handleUploadHeaderImage('mainCharacter', file)}
                            />
                        </div>
                        <div className="flex-1 max-w-sm">
                            <HeaderImageCard 
                                title={displayLanguage === 'vi' ? "Xưởng / Gara (Bối cảnh)" : "Workshop / Garage (Stage)"}
                                description={scriptData.workshopPrompt}
                                imageSrc={scriptData.headerImages?.workshop}
                                isLoading={!!scriptData.isGeneratingHeader?.workshop}
                                aspectRatioClass={getAspectRatioClass()}
                                onRetry={() => handleRetryHeaderImage('workshop', scriptData.workshopPrompt)}
                                onDelete={() => handleDeleteImage('workshop')}
                                onDownload={() => scriptData.headerImages?.workshop && handleDownloadUrl(scriptData.headerImages.workshop, 'workshop.png')}
                                onPreview={() => setPreviewImage(scriptData.headerImages?.workshop || null)}
                                onEdit={() => openHeaderEditModal('workshop')}
                                onUpload={(file) => handleUploadHeaderImage('workshop', file)}
                            />
                        </div>
                        </div>
                        <div className="border-t border-gold-900/50 my-6"></div>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16">
                            
                            <div className="space-y-8 bg-luxury-panel/30 p-6 rounded-lg border border-gold-900/30">
                                <h3 className="text-center text-gray-400 font-serif italic text-lg border-b border-gray-800 pb-4 mb-4">{displayLanguage === 'vi' ? 'TRẠNG THÁI BAN ĐẦU (Cũ)' : 'INITIAL STATE (The Old)'}</h3>
                                
                                <HeaderImageCard title={displayLanguage === 'vi' ? "1. Xe (Nguyên trạng)" : "1. Vehicle (Initial)"} description={scriptData.initialVehiclePrompt} imageSrc={scriptData.headerImages?.initialVehicle} isLoading={!!scriptData.isGeneratingHeader?.initialVehicle} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('initialVehicle', scriptData.initialVehiclePrompt)} onDelete={() => handleDeleteImage('initialVehicle')} onDownload={() => scriptData.headerImages?.initialVehicle && handleDownloadUrl(scriptData.headerImages.initialVehicle, 'initial_vehicle.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.initialVehicle || null)} onEdit={() => openHeaderEditModal('initialVehicle')} onUpload={(file) => handleUploadHeaderImage('initialVehicle', file)} />
                                
                                <HeaderImageCard title={displayLanguage === 'vi' ? "2. Động cơ (Cũ)" : "2. The Heart (Old)"} description={scriptData.initialPartsEnginePrompt} imageSrc={scriptData.headerImages?.initialPartsEngine} isLoading={!!scriptData.isGeneratingHeader?.initialPartsEngine} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('initialPartsEngine', scriptData.initialPartsEnginePrompt)} onDelete={() => handleDeleteImage('initialPartsEngine')} onDownload={() => scriptData.headerImages?.initialPartsEngine && handleDownloadUrl(scriptData.headerImages.initialPartsEngine, 'initial_engine.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.initialPartsEngine || null)} onEdit={() => openHeaderEditModal('initialPartsEngine')} onUpload={(file) => handleUploadHeaderImage('initialPartsEngine', file)} />

                                <HeaderImageCard title={displayLanguage === 'vi' ? "3. Khung sườn (Cũ)" : "3. The Bones (Old)"} description={scriptData.initialPartsFramePrompt} imageSrc={scriptData.headerImages?.initialPartsFrame} isLoading={!!scriptData.isGeneratingHeader?.initialPartsFrame} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('initialPartsFrame', scriptData.initialPartsFramePrompt)} onDelete={() => handleDeleteImage('initialPartsFrame')} onDownload={() => scriptData.headerImages?.initialPartsFrame && handleDownloadUrl(scriptData.headerImages.initialPartsFrame, 'initial_frame.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.initialPartsFrame || null)} onEdit={() => openHeaderEditModal('initialPartsFrame')} onUpload={(file) => handleUploadHeaderImage('initialPartsFrame', file)} />

                                <HeaderImageCard title={displayLanguage === 'vi' ? "4. Thân vỏ (Cũ)" : "4. The Face (Old)"} description={scriptData.initialPartsBodyPrompt} imageSrc={scriptData.headerImages?.initialPartsBody} isLoading={!!scriptData.isGeneratingHeader?.initialPartsBody} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('initialPartsBody', scriptData.initialPartsBodyPrompt)} onDelete={() => handleDeleteImage('initialPartsBody')} onDownload={() => scriptData.headerImages?.initialPartsBody && handleDownloadUrl(scriptData.headerImages.initialPartsBody, 'initial_body.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.initialPartsBody || null)} onEdit={() => openHeaderEditModal('initialPartsBody')} onUpload={(file) => handleUploadHeaderImage('initialPartsBody', file)} />
                                
                                <HeaderImageCard title={displayLanguage === 'vi' ? "5. Nội thất (Cũ)" : "5. The Cabin (Old)"} description={scriptData.initialPartsInteriorPrompt} imageSrc={scriptData.headerImages?.initialPartsInterior} isLoading={!!scriptData.isGeneratingHeader?.initialPartsInterior} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('initialPartsInterior', scriptData.initialPartsInteriorPrompt)} onDelete={() => handleDeleteImage('initialPartsInterior')} onDownload={() => scriptData.headerImages?.initialPartsInterior && handleDownloadUrl(scriptData.headerImages.initialPartsInterior, 'initial_interior.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.initialPartsInterior || null)} onEdit={() => openHeaderEditModal('initialPartsInterior')} onUpload={(file) => handleUploadHeaderImage('initialPartsInterior', file)} />
                            </div>

                            <div className="space-y-8 bg-luxury-panel/30 p-6 rounded-lg border border-gold-900/30">
                                <h3 className="text-center text-gold-500 font-serif italic text-lg border-b border-gold-800 pb-4 mb-4">{displayLanguage === 'vi' ? 'TRẠNG THÁI HOÀN THIỆN (Mới)' : 'FINAL STATE (The New)'}</h3>
                                
                                <HeaderImageCard title={displayLanguage === 'vi' ? "6. Xe (Hoàn thiện)" : "6. Vehicle (Restored)"} description={scriptData.finalVehiclePrompt} imageSrc={scriptData.headerImages?.finalVehicle} isLoading={!!scriptData.isGeneratingHeader?.finalVehicle} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('finalVehicle', scriptData.finalVehiclePrompt)} onDelete={() => handleDeleteImage('finalVehicle')} onDownload={() => scriptData.headerImages?.finalVehicle && handleDownloadUrl(scriptData.headerImages.finalVehicle, 'final_vehicle.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.finalVehicle || null)} onEdit={() => openHeaderEditModal('finalVehicle')} onUpload={(file) => handleUploadHeaderImage('finalVehicle', file)} />

                                <HeaderImageCard title={displayLanguage === 'vi' ? "7. Động cơ (Mới)" : "7. The Heart (New)"} description={scriptData.finalPartsEnginePrompt} imageSrc={scriptData.headerImages?.finalPartsEngine} isLoading={!!scriptData.isGeneratingHeader?.finalPartsEngine} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('finalPartsEngine', scriptData.finalPartsEnginePrompt)} onDelete={() => handleDeleteImage('finalPartsEngine')} onDownload={() => scriptData.headerImages?.finalPartsEngine && handleDownloadUrl(scriptData.headerImages.finalPartsEngine, 'final_engine.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.finalPartsEngine || null)} onEdit={() => openHeaderEditModal('finalPartsEngine')} onUpload={(file) => handleUploadHeaderImage('finalPartsEngine', file)} />
                                
                                <HeaderImageCard title={displayLanguage === 'vi' ? "8. Khung sườn (Mới)" : "8. The Bones (New)"} description={scriptData.finalPartsFramePrompt} imageSrc={scriptData.headerImages?.finalPartsFrame} isLoading={!!scriptData.isGeneratingHeader?.finalPartsFrame} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('finalPartsFrame', scriptData.finalPartsFramePrompt)} onDelete={() => handleDeleteImage('finalPartsFrame')} onDownload={() => scriptData.headerImages?.finalPartsFrame && handleDownloadUrl(scriptData.headerImages.finalPartsFrame, 'final_frame.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.finalPartsFrame || null)} onEdit={() => openHeaderEditModal('finalPartsFrame')} onUpload={(file) => handleUploadHeaderImage('finalPartsFrame', file)} />

                                <HeaderImageCard title={displayLanguage === 'vi' ? "9. Thân vỏ (Mới)" : "9. The Face (New)"} description={scriptData.finalPartsBodyPrompt} imageSrc={scriptData.headerImages?.finalPartsBody} isLoading={!!scriptData.isGeneratingHeader?.finalPartsBody} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('finalPartsBody', scriptData.finalPartsBodyPrompt)} onDelete={() => handleDeleteImage('finalPartsBody')} onDownload={() => scriptData.headerImages?.finalPartsBody && handleDownloadUrl(scriptData.headerImages.finalPartsBody, 'final_body.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.finalPartsBody || null)} onEdit={() => openHeaderEditModal('finalPartsBody')} onUpload={(file) => handleUploadHeaderImage('finalPartsBody', file)} />
                                
                                <HeaderImageCard title={displayLanguage === 'vi' ? "10. Nội thất (Mới)" : "10. The Cabin (New)"} description={scriptData.finalPartsInteriorPrompt} imageSrc={scriptData.headerImages?.finalPartsInterior} isLoading={!!scriptData.isGeneratingHeader?.finalPartsInterior} aspectRatioClass={getAspectRatioClass()} onRetry={() => handleRetryHeaderImage('finalPartsInterior', scriptData.finalPartsInteriorPrompt)} onDelete={() => handleDeleteImage('finalPartsInterior')} onDownload={() => scriptData.headerImages?.finalPartsInterior && handleDownloadUrl(scriptData.headerImages.finalPartsInterior, 'final_interior.png')} onPreview={() => setPreviewImage(scriptData.headerImages?.finalPartsInterior || null)} onEdit={() => openHeaderEditModal('finalPartsInterior')} onUpload={(file) => handleUploadHeaderImage('finalPartsInterior', file)} />
                            </div>
                        </div>
                    </div>

                    {renderScenes()}

                    <div className="text-center text-gold-800 text-sm mt-10 font-serif italic">{displayLanguage === 'vi' ? '— KẾT THÚC KỊCH BẢN —' : '— END OF SCRIPT —'}</div>
                </div>
            )}
            
            {showKeyModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm">
                    <div className="bg-luxury-panel border border-gold-600 p-6 rounded-lg w-full max-w-md shadow-[0_0_30px_rgba(0,0,0,0.8)]">
                        <div className="flex justify-between items-center mb-4">
                            <h3 className="text-gold-400 font-serif text-xl uppercase tracking-widest flex items-center gap-2">
                                <Key size={18}/> API Key Manager
                            </h3>
                            <button onClick={() => setShowKeyModal(false)} className="text-gray-400 hover:text-white">
                                <X size={20} />
                            </button>
                        </div>
                        <p className="text-gray-400 text-xs mb-4">
                            Thêm nhiều API Key để tự động chuyển đổi khi hết hạn mức (Quota Exceeded). Key được lưu an toàn trong trình duyệt của bạn.
                        </p>
                        <div className="flex gap-2 mb-6">
                            <input 
                                type="text"
                                value={newKeyInput}
                                onChange={(e) => setNewKeyInput(e.target.value)}
                                placeholder="Paste Gemini API Key here..."
                                className="flex-1 bg-black border border-gold-800 rounded p-2 text-white text-xs focus:border-gold-500 outline-none"
                            />
                            <button 
                                onClick={handleAddKey}
                                disabled={!newKeyInput.trim()}
                                className="bg-gold-600 text-black px-3 py-2 rounded font-bold hover:bg-gold-500 disabled:opacity-50"
                            >
                                <Plus size={16} />
                            </button>
                        </div>
                        <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar">
                            {apiKeys.length === 0 ? (
                                <p className="text-gray-600 text-center text-xs italic">Chưa có key nào. Đang dùng mặc định (nếu có).</p>
                            ) : (
                                apiKeys.map((key, index) => (
                                    <div key={index} className="flex justify-between items-center bg-black/50 p-2 rounded border border-gray-800">
                                        <span className="text-gray-300 text-xs font-mono">
                                            {key.substring(0, 8)}...{key.substring(key.length - 6)}
                                        </span>
                                        <button 
                                            onClick={() => handleRemoveKey(index)}
                                            className="text-red-500 hover:text-red-400"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {previewImage && (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-sm p-8" onClick={() => setPreviewImage(null)}><div className="relative max-w-full max-h-full"><img src={previewImage} alt="Preview" className="max-w-full max-h-[90vh] object-contain rounded shadow-[0_0_50px_rgba(212,175,55,0.2)] border border-gold-900" /><button onClick={() => setPreviewImage(null)} className="absolute -top-4 -right-4 bg-gold-600 text-black rounded-full p-2 hover:bg-gold-500 transition-colors shadow-lg"><X size={20} /></button></div></div>)}
            {editTarget && (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"><div className="bg-luxury-panel border border-gold-600 p-6 rounded-lg w-full max-w-lg shadow-[0_0_30px_rgba(0,0,0,0.8)]"><h3 className="text-gold-400 font-serif text-xl mb-4 uppercase tracking-widest flex items-center gap-2"><Sparkles size={18}/> {displayLanguage === 'vi' ? 'Chỉnh sửa hình ảnh (AI)' : 'Edit Image (AI)'}</h3><p className="text-gray-400 text-xs mb-4">{displayLanguage === 'vi' ? 'Nhập lệnh chỉnh sửa để AI thực hiện thay đổi trên hình ảnh hiện tại (Ví dụ: "Đổi màu xe sang đỏ", "Thêm ánh sáng đèn neon").' : 'Enter edit prompt for AI to modify the current image (e.g., "Change car color to red", "Add neon lighting").'}</p><textarea value={editPrompt} onChange={(e) => setEditPrompt(e.target.value)} placeholder={displayLanguage === 'vi' ? "Nhập yêu cầu chỉnh sửa..." : "Enter edit request..."} className="w-full h-32 bg-black border border-gold-800 rounded p-3 text-white focus:border-gold-500 outline-none resize-none mb-6" /><div className="flex justify-end gap-3"><button onClick={() => setEditTarget(null)} className="px-4 py-2 text-gray-400 hover:text-white transition-colors text-sm" disabled={isProcessingEdit}>{displayLanguage === 'vi' ? 'HỦY BỎ' : 'CANCEL'}</button><button onClick={submitEditImage} disabled={isProcessingEdit || !editPrompt.trim()} className="px-6 py-2 bg-gold-600 text-black font-bold rounded hover:bg-gold-500 transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">{isProcessingEdit ? <Loader2 className="animate-spin" size={16}/> : <Check size={16}/>}{isProcessingEdit ? (displayLanguage === 'vi' ? 'ĐANG XỬ LÝ...' : 'PROCESSING...') : (displayLanguage === 'vi' ? 'XÁC NHẬN' : 'CONFIRM')}</button></div></div></div>)}
            </div>
        </div>
      </div>
    </div>
  );
};

export default App;
