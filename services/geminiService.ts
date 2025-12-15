
import { GoogleGenAI, Type, Schema, GenerateContentResponse } from "@google/genai";
import { AspectRatio, ScriptResponse, VehicleAnalysis, SceneData } from "../types";

// --- KEY ROTATION MANAGER ---
let userApiKeys: string[] = [];
let currentKeyIndex = 0;

export const setApiKeys = (keys: string[]) => {
  userApiKeys = keys.filter(k => k.trim() !== "");
  currentKeyIndex = 0;
};

// Helper for safe environment variable access
const getEnvApiKey = () => {
  try {
    return process.env.API_KEY;
  } catch {
    return undefined;
  }
};

const getClient = () => {
  const envKey = getEnvApiKey();
  const key = userApiKeys.length > 0 
    ? userApiKeys[currentKeyIndex] 
    : envKey;

  if (!key) {
    throw new Error("No API Key available. Please add a key in settings.");
  }
  return new GoogleGenAI({ apiKey: key });
};

// --- ROBUST ERROR HANDLING WRAPPER ---
const executeWithKeyRotation = async <T>(operation: (ai: GoogleGenAI) => Promise<T>): Promise<T> => {
  let attempts = 0;
  const maxRetriesPerKey = 3; 

  while (true) {
    try {
      const ai = getClient();
      return await operation(ai);
    } catch (error: any) {
      attempts++;

      // ✅ Handle Timeout Errors specifically
      const isTimeout = error.message?.includes("timed out") || error.message?.includes("timeout");
      if (isTimeout && userApiKeys.length > 1) {
        console.warn(`Key ${currentKeyIndex} timeout. Rotating to next key...`);
        currentKeyIndex = (currentKeyIndex + 1) % userApiKeys.length;
        attempts = 0;
        continue;
      }

      // 503/500 - Exponential Backoff
      if (error.status === 503 || error.status === 500 || error.message?.includes("overloaded")) {
        if (attempts <= maxRetriesPerKey) {
          const delay = Math.pow(2, attempts) * 1000;
          console.warn(`Model overloaded. Retrying in ${delay}ms...`);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
      }

      // 429 - Quota Exceeded
      const isQuotaError = error.message?.includes("429") || error.status === 429;
      if (isQuotaError && userApiKeys.length > 1) {
        console.warn(`Key ${currentKeyIndex} quota exceeded. Rotating...`);
        currentKeyIndex = (currentKeyIndex + 1) % userApiKeys.length;
        attempts = 0;
        continue;
      }
      
      throw error;
    }
  }
};

// --- TIMEOUT HELPER ---
const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, errorMessage: string): Promise<T> => {
  let timer: any;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
  });
  return Promise.race([
    promise.then(val => { clearTimeout(timer); return val; }),
    timeoutPromise
  ]);
};

// --- ANALYZE VEHICLE (HYBRID STRATEGY) ---
export const analyzeVehicle = async (
  idea: string,
  imageBase64: string | null
): Promise<VehicleAnalysis> => {
  // Strategy: Try Pro first for quality. If failed, fallback to Flash for reliability.
  try {
      return await executeWithKeyRotation(async (ai) => {
        return await _internalAnalyze(ai, "gemini-3-pro-preview", idea, imageBase64);
      });
  } catch (error) {
      console.warn("Gemini 3.0 Pro failed/overloaded. Falling back to Gemini 2.5 Flash.", error);
      return await executeWithKeyRotation(async (ai) => {
        return await _internalAnalyze(ai, "gemini-2.5-flash", idea, imageBase64);
      });
  }
};

const _internalAnalyze = async (ai: GoogleGenAI, model: string, idea: string, imageBase64: string | null) => {
    const prompt = `
      Role: Master Automotive Restoration Engineer, Director of Photography (DOP).
      Task: Analyze the vehicle based on user idea/image to create a Restoration Plan and Cinematic Style.
      
      CORE PHILOSOPHY: "RESTORE FIRST, REPLACE LAST". 
      
      User Idea: "${idea}"

      REQUIREMENT: Return valid JSON.
      
      CRITICAL: First, DETECT 'vehicleType' (CAR or MOTORCYCLE).
      
      CONTENT REQUIREMENTS for 'fullAnalysisTextEn' (Markdown):
      
      1. ## Identification
         - Vehicle Type, Brand, Model, Year.

      2. ## VISUAL CONDITION (Crucial for StartFrame)
         - Identify the specific condition: e.g., "Heavy Rust", "Barn Find Dust", "Accident Damage", "Missing Headlights", "Flat Tires", "Wrecked".
         - Be honest about the damage.

      3. ## CINEMATIC ATMOSPHERE (Lighting & Mood)
         - **Lighting Mood:** Define the specific lighting consistency for the workshop.

      4. ## ANATOMY BREAKDOWN (Polymorphic based on Type)
         - **The Heart (Engine):** Type, Cooling.
         - **The Bones (Frame):** Chassis type.
         - **The Face (Body):** 
            - IF CAR: Panels, Paint. 
            - IF MOTO: Fairings, Tank, Fenders.
         - **The Cabin/Controls:** 
            - IF CAR: Interior, Dashboard, Seats. 
            - IF MOTO: Handlebars, Instrument Cluster, Saddle/Seat.

      5. ## RESTORATION PLAN (V-Shape Workflow)
         ### Phase 0: ARRIVAL & INSPECTION (Initial State)
         ### Phase A: STRIP DOWN (Disassembly)
         ### Phase B: CORE RESTORATION (Engine/Frame)
         ### Phase C: ASSEMBLY (Build Up)
         ### Phase D: TEST DRIVE & REVEAL (Final State)

      'fullAnalysisTextVi' must be a faithful Vietnamese translation.
    `;

    const schema: Schema = {
      type: Type.OBJECT,
      properties: {
        vehicleType: { type: Type.STRING, enum: ["CAR", "MOTORCYCLE"] },
        brand: { type: Type.STRING },
        model: { type: Type.STRING },
        year: { type: Type.STRING },
        features: { type: Type.STRING },
        visualCondition: { type: Type.STRING, description: "Keywords describing current damage state (e.g. 'Rusty, Dented, Dusty')" },
        restorePlan: { type: Type.STRING },
        lightingMood: { type: Type.STRING },
        fullAnalysisTextEn: { type: Type.STRING },
        fullAnalysisTextVi: { type: Type.STRING }
      },
      required: ["vehicleType", "brand", "model", "year", "visualCondition", "lightingMood", "fullAnalysisTextEn", "fullAnalysisTextVi"]
    };

    const parts: any[] = [{ text: prompt }];
    if (imageBase64) {
      const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, "");
      parts.unshift({
        inlineData: {
          mimeType: 'image/png',
          data: base64Data
        }
      });
    }

    const response = await ai.models.generateContent({
      model: model,
      contents: { parts },
      config: {
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });

    if (!response.text) throw new Error("Could not analyze vehicle");
    return JSON.parse(response.text) as VehicleAnalysis;
}

// --- SCRIPT GENERATION (FLASH-ONLY OPTIMIZED & RESUMABLE) ---
export const generateRestorationScript = async (
  idea: string,
  totalSceneCount: number,
  aspectRatio: AspectRatio,
  analysisData?: VehicleAnalysis,
  existingScript?: ScriptResponse // Optional: For Resuming
): Promise<ScriptResponse> => {
  return executeWithKeyRotation(async (ai) => {
    
    // ✅ FLASH-ONLY STRATEGY
    const MODEL = "gemini-2.5-flash";
    
    // Determine where we start
    const alreadyGeneratedCount = existingScript?.scenes?.length || 0;
    const remainingScenes = totalSceneCount - alreadyGeneratedCount;
    
    if (remainingScenes <= 0 && existingScript) {
        return existingScript; // Nothing to do
    }

    // ✅ DYNAMIC BATCH SIZE
    let BATCH_SIZE: number;
    if (remainingScenes <= 10) {
      BATCH_SIZE = 5; 
    } else if (remainingScenes <= 30) {
      BATCH_SIZE = 8;
    } else {
      BATCH_SIZE = 10;
    }
    
    const totalBatches = Math.ceil(remainingScenes / BATCH_SIZE);
    
    // ✅ STANDARD TIMEOUT: Base 60s + 5s per scene (Flash is fast)
    const TIMEOUT_PER_BATCH = 60000 + (BATCH_SIZE * 5000);
    
    // Initialize accumulation containers
    let allScenes: SceneData[] = []; 
    // If resuming, we don't need to fetch global prompts again
    let cumulativeScript: Partial<ScriptResponse> = existingScript || {};
    
    // Determine Previous Context for Continuity
    let previousContext = "Initial State: Vehicle has just arrived at workshop.";
    if (existingScript && existingScript.scenes.length > 0) {
        const lastScene = existingScript.scenes[existingScript.scenes.length - 1];
        previousContext = `RESUMING SCRIPT. Previous Scene ${lastScene.sceneNumber} Ended. State: ${lastScene.endFrame.visualDescriptionEn}. Phase: ${lastScene.phaseEn}.`;
    }

    console.log(`🚀 HYBRID ENGINE: ${existingScript ? 'RESUMING' : 'STARTING'} Scripting with ${MODEL}`);
    console.log(`Target: ${totalSceneCount} | Existing: ${alreadyGeneratedCount} | Remaining: ${remainingScenes} | Batches: ${totalBatches}`);
    console.log(`⏱️ Timeout Budget: ${TIMEOUT_PER_BATCH / 1000}s per batch`);

    // Detect Type
    const isMoto = analysisData?.vehicleType === 'MOTORCYCLE';
    const vehicleTypeStr = isMoto ? "MOTORCYCLE" : "CAR";

    // --- BATCH GENERATION LOOP ---
    for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
      // Calculate global scene numbers
      const startSceneNum = alreadyGeneratedCount + (batchIdx * BATCH_SIZE) + 1;
      const endSceneNum = Math.min(alreadyGeneratedCount + (batchIdx + 1) * BATCH_SIZE, totalSceneCount);
      
      console.log(`⚡ Generating Batch ${batchIdx + 1}/${totalBatches} (Scenes ${startSceneNum}-${endSceneNum})...`);

      const globalLighting = analysisData?.lightingMood || "Cinematic workshop lighting with warm tungsten practicals and cool daylight accents";
      const conditionContext = analysisData?.visualCondition ? `CURRENT DAMAGED STATE: ${analysisData.visualCondition}` : "State: Needs restoration";
      
      const analysisContext = analysisData 
        ? `VEHICLE TYPE: ${vehicleTypeStr}. MODEL: ${analysisData.brand} ${analysisData.model} (${analysisData.year}). \nGLOBAL LIGHTING ANCHOR: ${globalLighting}.\n${conditionContext}`
        : `VEHICLE TYPE: ${vehicleTypeStr}.`;

      // Only ask for Global Prompts (Title, Header Images) if we are starting from scratch (Batch 0 and no existing script)
      const isGlobalPromptNeeded = batchIdx === 0 && !existingScript;

      // --- 3-ZONE PACING STRATEGY (V-SHAPE + POLYMORPHIC LOGIC) ---
      let pacingInstruction = "";
      const progress = startSceneNum / totalSceneCount;
      const remainingGlobal = totalSceneCount - endSceneNum;

      // Define Actions based on Vehicle Type
      const arrivalAction = isMoto 
        ? "Unload from pickup/van -> Engage Kickstand -> Push to Bike Lift -> Secure straps." 
        : "Unload -> Push/Drive into workshop -> Position on Car Lift.";
        
      const testDriveAction = isMoto
        ? "Put on Helmet -> Disengage Kickstand -> Start Engine (Kick or Button) -> Dynamic Leaning/Cornering shots."
        : "Enter Cabin -> Start Engine -> Rollout -> Dynamic Driving.";

      const interiorTerm = isMoto ? "Seat/Saddle & Handlebars" : "Interior/Cabin";
      const bodyTerm = isMoto ? "Fairings & Tank" : "Body Panels";

      if (startSceneNum === 1) {
          // ZONE 1: MANDATORY ARRIVAL (Scenes 1-3)
          pacingInstruction = `
          *** PACING OVERRIDE: ZONE 1 - ARRIVAL (${vehicleTypeStr}) ***
          Scenes 1 to 3 MUST depict the vehicle arriving in its CURRENT DAMAGED STATE.
          - Scene 1: Arrival outside. Show the ${analysisData?.visualCondition || 'damage'} clearly.
          - Scene 2: Moving into workshop (${arrivalAction}).
          - Scene 3: Positioned on lift, ready for work.
          DO NOT start disassembly until Scene 4.
          `;
      } else if (remainingGlobal < 4) {
          // ZONE 4: MANDATORY ENDING (Final 4 Scenes)
          pacingInstruction = `
          *** PACING OVERRIDE: ZONE 4 - THE PAYOFF (${vehicleTypeStr}) ***
          CRITICAL: THE RESTORATION IS FINISHED. STOP ALL REPAIRS.
          - Scene ${totalSceneCount - 3}: Engine Start (First roar).
          - Scene ${totalSceneCount - 2}: Rollout (Leaving dark garage into sunlight).
          - Scene ${totalSceneCount - 1}: Driving Shot (${testDriveAction}).
          - Scene ${totalSceneCount}: Final Beauty Shot.
          `;
      } else if (progress < 0.35) {
          // ZONE 1: STRIP DOWN (V-Shape Down)
          pacingInstruction = `
          *** PACING OVERRIDE: PHASE A - STRIP DOWN ***
          Focus on DISASSEMBLY. Remove ${bodyTerm}, remove ${interiorTerm}.
          The goal is to reach 'BARE METAL' or 'BARE FRAME'.
          End this phase with ENGINE DROP / REMOVAL.
          `;
      } else if (progress < 0.65) {
          // ZONE 2: CORE RESTORATION (Visual Priority - Welding/Paint/Wheels)
          pacingInstruction = `
          *** PACING OVERRIDE: PHASE B - CORE RESTORATION (VISUAL PRIORITY) ***
          This phase MUST focus on HIGH-CONTRAST VISUALS (allocate 75% of scenes here):
          
          1. STRUCTURE WELDING: Bright TIG/MIG sparks flying on bare metal frame. High contrast lighting. Use 'REF_INITIAL_FRAME' as source.
          2. WHEEL RESTORATION: Polishing metal rims to mirror finish or mounting new tires.
          3. PAINTING PROCESS: Spraying Primer -> Color -> Clear Coat. Focus on Hood (Car) or Tank (Moto). Show 'Wet Paint' texture reflecting booth lights. Use 'REF_FINAL_BODY' as source.
          
          Minor allocation (25%):
          - Essential Engine work (Piston installation).
          - Quick Interior/Seat upholstery.
          
          AVOID generic cleaning. Focus on SPARKS, SPRAY, and SHINE.
          `;
      } else {
          // ZONE 3: BUILD UP (V-Shape Up)
          pacingInstruction = `
          *** PACING OVERRIDE: PHASE C - ASSEMBLY ***
          Start assembling from INSIDE OUT.
          - Install Engine & Suspension.
          - Install ${interiorTerm}.
          - Install ${bodyTerm} (Final Assembly).
          - Final Polish.
          The vehicle must be fully assembled before the final batch.
          `;
      }

      const systemInstruction = `
        Role: Expert Automotive Film Director, Cinematographer (DOP) & Veo Prompt Engineer.
        Task: Create a MASTER RESTORATION SCRIPT (Batch ${batchIdx + 1} of ${totalBatches}).
        
        ${analysisContext}

        CURRENT BATCH: Generate Scenes ${startSceneNum}-${endSceneNum} ONLY.
        PREVIOUS CONTEXT: ${previousContext}
        TOTAL VIDEO SCENES: ${totalSceneCount}.

        ${pacingInstruction}

        --- CINEMATOGRAPHY RULES (THE 8-SECOND RULE) ---
        1. TIME: Each scene represents approx 8 seconds of video.
        2. ACTION: Describe ONLY ONE specific main action per scene to avoid video morphing.
        3. FLOW: StartFrame -> Action -> EndFrame. The prompt must bridge this gap.
        4. CONSISTENCY: EVERY scene must start with the Global Lighting Anchor.
        
        --- VEO PROMPT STRUCTURE (Narrative Prose) ---
        You must write 'veoPromptEn' (and 'veoPromptVi') as a continuous cinematic description using these exact bold tags:

        "**[LIGHTING & ATMOSPHERE]:** [Insert Global Lighting Anchor here]. **[SCENE SETTING]:** [Visual description of Start Frame]. **[DIRECTOR'S ACTION]:** [Detailed mechanic action: specific tool, specific hand movement, interaction with the part]. **[CAMERA WORK]:** [Specific lens (e.g. Macro 100mm, Wide 24mm) + Movement (e.g. Slow Dolly In, Truck Left, Handheld shake, Rack Focus)]. **[AUDIOSCAPE]:** [Immersive SFX matching the action]. **[RESULT]:** [Visual description of End Frame]."

        --- DATA MAPPING ---
        - 'sfxDetails': Precise timeline (e.g. "00:01 Metal clank").
        - 'isTimelapse': true only for long processes (painting, drying, sandblasting).
        - 'imageInputSource': Use REF_* tags or PREV_SCENE.

        OUTPUT: JSON only, no markdown.
      `;

      const schema: Schema = {
        type: Type.OBJECT,
        properties: {
          ...(isGlobalPromptNeeded ? {
            titleEn: { type: Type.STRING },
            titleVi: { type: Type.STRING },
            mainCharacterPrompt: { type: Type.STRING },
            workshopPrompt: { type: Type.STRING },
            initialVehiclePrompt: { type: Type.STRING },
            finalVehiclePrompt: { type: Type.STRING },
            initialPartsEnginePrompt: { type: Type.STRING },
            finalPartsEnginePrompt: { type: Type.STRING },
            initialPartsFramePrompt: { type: Type.STRING },
            finalPartsFramePrompt: { type: Type.STRING },
            initialPartsBodyPrompt: { type: Type.STRING },
            finalPartsBodyPrompt: { type: Type.STRING },
            initialPartsInteriorPrompt: { type: Type.STRING },
            finalPartsInteriorPrompt: { type: Type.STRING }
          } : {}),
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sceneNumber: { type: Type.INTEGER },
                phaseEn: { type: Type.STRING },
                phaseVi: { type: Type.STRING },
                duration: { type: Type.STRING },
                audioDescriptionEn: { type: Type.STRING },
                audioDescriptionVi: { type: Type.STRING },
                sfxDetailsEn: { type: Type.STRING },
                sfxDetailsVi: { type: Type.STRING },
                toolsUsedEn: { type: Type.STRING },
                toolsUsedVi: { type: Type.STRING },
                technicalMethodEn: { type: Type.STRING },
                technicalMethodVi: { type: Type.STRING },
                veoPromptEn: { type: Type.STRING },
                veoPromptVi: { type: Type.STRING },
                isTimelapse: { type: Type.BOOLEAN },
                cameraMovementEn: { type: Type.STRING },
                cameraMovementVi: { type: Type.STRING },
                startFrame: {
                  type: Type.OBJECT,
                  properties: {
                    visualDescriptionEn: { type: Type.STRING },
                    visualDescriptionVi: { type: Type.STRING },
                    actionDetailsEn: { type: Type.STRING },
                    actionDetailsVi: { type: Type.STRING },
                    cameraAngleEn: { type: Type.STRING },
                    cameraAngleVi: { type: Type.STRING },
                    imagePrompt: { type: Type.STRING },
                    imageInputSource: { type: Type.STRING }
                  },
                  required: ["visualDescriptionEn", "visualDescriptionVi", "actionDetailsEn", "actionDetailsVi", "cameraAngleEn", "cameraAngleVi", "imagePrompt", "imageInputSource"]
                },
                endFrame: {
                  type: Type.OBJECT,
                  properties: {
                    visualDescriptionEn: { type: Type.STRING },
                    visualDescriptionVi: { type: Type.STRING },
                    imagePrompt: { type: Type.STRING }
                  },
                  required: ["visualDescriptionEn", "visualDescriptionVi", "imagePrompt"]
                }
              },
              required: ["sceneNumber", "phaseEn", "phaseVi", "duration", "veoPromptEn", "veoPromptVi", "isTimelapse", "startFrame", "endFrame"]
            }
          }
        },
        required: ["scenes"]
      };

      try {
        const apiCall = ai.models.generateContent({
            model: MODEL,
            contents: `User Idea: "${idea}". Generate Batch ${batchIdx+1}: Scenes ${startSceneNum}-${endSceneNum}.`,
            config: {
            systemInstruction: systemInstruction,
            responseMimeType: "application/json",
            responseSchema: schema
            }
        });

        const response = await withTimeout(
            apiCall, 
            TIMEOUT_PER_BATCH, 
            `Batch ${batchIdx+1} timeout`
        );

        if (!(response as GenerateContentResponse).text) {
            throw new Error(`Batch ${batchIdx + 1} returned no content`);
        }
        
        const batchData = JSON.parse((response as GenerateContentResponse).text!) as ScriptResponse;

        // Merge data
        if (isGlobalPromptNeeded) {
            cumulativeScript = { ...batchData, scenes: existingScript?.scenes || [] };
        }
        
        if (batchData.scenes && batchData.scenes.length > 0) {
            // Fix scene numbers if AI got confused (Enforce sequential)
            const correctedScenes = batchData.scenes.map((s, idx) => ({
                ...s,
                sceneNumber: startSceneNum + idx // Override to ensure continuity
            }));

            allScenes = [...allScenes, ...correctedScenes];
            const lastScene = correctedScenes[correctedScenes.length - 1];
            previousContext = `Scene ${lastScene.sceneNumber} ended. Phase: ${lastScene.phaseEn}. Status: ${lastScene.endFrame.visualDescriptionEn}. Next: Scene ${lastScene.sceneNumber + 1}.`;
        }
      } catch (error: any) {
          console.error(`Error in batch ${batchIdx+1}:`, error);
          // 🛑 PARTIAL RETURN STRATEGY
          // If we fail midway, don't throw everything away. Return what we have so far.
          if (allScenes.length > 0 || (existingScript && existingScript.scenes.length > 0)) {
              console.warn("Returning PARTIAL script due to error.");
              
              // Combine existing scenes + new generated scenes
              const finalScenes = [...(existingScript?.scenes || []), ...allScenes];
              finalScenes.sort((a, b) => a.sceneNumber - b.sceneNumber);

              return {
                  ...cumulativeScript as ScriptResponse,
                  scenes: finalScenes
              };
          }
          throw error; // If we haven't generated anything new and failed immediately, throw.
      }
    }

    // Final assembly (Happy Path)
    const finalScenes = [...(existingScript?.scenes || []), ...allScenes];
    finalScenes.sort((a, b) => a.sceneNumber - b.sceneNumber);

    const finalResponse: ScriptResponse = {
      ...cumulativeScript as ScriptResponse,
      scenes: finalScenes
    };
    
    return finalResponse;
  });
};

// --- IMAGE GENERATION (SWITCHED TO PRO IMAGE - NANO BANANA PRO) ---
export const generateSceneImage = async (prompt: string, aspectRatio: AspectRatio): Promise<string> => {
  return executeWithKeyRotation(async (ai) => {
    if (!prompt || prompt.trim() === "") throw new Error("Prompt is required");
    
    const response = await ai.models.generateContent({
      model: 'gemini-3-pro-image-preview', // ✅ UPDATED TO PRO
      contents: { parts: [{ text: prompt }] },
      config: { imageConfig: { aspectRatio: aspectRatio as any, imageSize: "1K" } } // ✅ RESTORED 1K
    });
    
    for (const part of response.candidates?.[0]?.content?.parts || []) {
      if (part.inlineData) return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
    }
    throw new Error("No image data returned");
  });
};

export const generateImageFromReference = async (base64Reference: string, prompt: string, aspectRatio: AspectRatio): Promise<string> => {
  return executeWithKeyRotation(async (ai) => {
    if (!prompt || prompt.trim() === "") throw new Error("Prompt is required");
    
    const base64Data = base64Reference.replace(/^data:image\/\w+;base64,/, "");
    // Enhanced prompt - REMOVED STRICT PRESERVE to allow final car repair
    const enhancedPrompt = `${prompt}. Ensure realistic scale and consistency with reference.`;

    const response = await ai.models.generateContent({
      model: 'gemini-3-pro-image-preview', // ✅ UPDATED TO PRO
      contents: {
        parts: [
          { inlineData: { mimeType: 'image/png', data: base64Data } },
          { text: enhancedPrompt }
        ]
      },
      config: { imageConfig: { aspectRatio: aspectRatio as any, imageSize: "1K" } } // ✅ RESTORED 1K
    });
    
    for (const part of response.candidates?.[0]?.content?.parts || []) {
      if (part.inlineData) return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
    }
    throw new Error("No image data returned");
  });
};

export const generateInitialVehicleFromUpload = async (imageBase64: string, aspectRatio: AspectRatio): Promise<string> => {
  return executeWithKeyRotation(async (ai) => {
    const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, "");
    // 🔥 STRICT GEOMETRY PROMPT KEPT ONLY FOR INITIAL UPLOAD
    const prompt = `Transform to restoration project photo. Aspect ratio ${aspectRatio}. CRITICAL: DO NOT REPAIR. Keep exact geometry. Keep missing parts missing (e.g. missing bumpers, broken lights). Keep the damaged area exposed. DO NOT ADD new parts. Make OLD, RUSTY, DUSTY. Keep brand/model identical. Simple background.`;
    
    const response = await ai.models.generateContent({
      model: 'gemini-3-pro-image-preview', // ✅ UPDATED TO PRO
      contents: {
        parts: [
          { inlineData: { mimeType: 'image/png', data: base64Data } },
          { text: prompt }
        ]
      },
      config: { imageConfig: { aspectRatio: aspectRatio as any, imageSize: "1K" } } // ✅ RESTORED 1K
    });
    
    for (const part of response.candidates?.[0]?.content?.parts || []) {
      if (part.inlineData) return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
    }
    throw new Error("Failed to process uploaded image");
  });
};

export const editGeneratedImage = async (base64Image: string, editPrompt: string, aspectRatio: AspectRatio): Promise<string> => {
  return generateImageFromReference(base64Image, editPrompt, aspectRatio);
};
