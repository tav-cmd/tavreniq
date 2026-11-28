import {buildSystemInstruction} from './capabilities.js';
const conversations = new Map();
const active = new Set();
const cooldowns = new Map();
export const keyFor = (guild,channel,user,mode='public') => `${guild}:${channel}:${user}:${mode}`;
export function forget(guild,channel,user) {
  for (const mode of ['public','private']) {
    const key=keyFor(guild,channel,user,mode);
    if(active.has(key)) throw new Error('Wait for your current answer, then use /forget.');
  }
  for (const mode of ['public','private']) conversations.delete(keyFor(guild,channel,user,mode));
}
export async function ask({guild,channel,user,mode='public',prompt,displayName,serverName}) {
  if(!process.env.GEMINI_API_KEY) throw new Error('AI chat is not configured yet. Set GEMINI_API_KEY in hosting variables.');
  if(prompt.length>4000) throw new Error('Please keep your message under 4,000 characters.');
  const key=keyFor(guild,channel,user,mode), now=Date.now();
  if(active.has(key)) throw new Error('Please wait for your current answer.');
  if(active.size>=5) throw new Error('I’m busy right now. Please try again shortly.');
  if(now-(cooldowns.get(user)||0)<5000) throw new Error('Please wait 5 seconds between AI requests.');
  active.add(key); cooldowns.set(user,now);
  try {
    const old=conversations.get(key);
    const history=old && now-old.at<30*60000 ? old.messages : [];
    const contents=[...history,{role:'user',parts:[{text:prompt}]}];
    const configuredModel=(process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();
    const requestBody=JSON.stringify({
      systemInstruction:{parts:[{text:buildSystemInstruction({displayName,serverName})}]},
      contents,generationConfig:{maxOutputTokens:1600}
    });
    const callModel=async model=>fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{
      method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':process.env.GEMINI_API_KEY},
      signal:AbortSignal.timeout(30000),body:requestBody
    });
    console.log(`Gemini request started (model: ${configuredModel}).`);
    const requestStarted=Date.now();
    let response=await callModel(configuredModel);
    console.log(`Gemini response received in ${Date.now()-requestStarted}ms (HTTP ${response.status}).`);
    // If the hosting variable contains a retired/invalid model name, try the current stable Flash once.
    if(response.status===404 && configuredModel!=='gemini-3.8-flash') {
      console.warn(`Gemini model ${configuredModel} returned 404; retrying with gemini-3.8-flash.`);
      const fallbackStarted=Date.now();
      response=await callModel('gemini-3.8-flash');
      console.log(`Gemini fallback response received in ${Date.now()-fallbackStarted}ms (HTTP ${response.status}).`);
    }
    if(!response.ok) {
      let apiError = '';
      try {
        const errorBody = await response.json();
        apiError = errorBody?.error?.message || errorBody?.message || '';
      } catch { /* Response may not contain JSON. */ }
      const safeDetail = String(apiError || response.statusText || 'No provider detail returned').replace(/[\\r\\n]+/g, ' ').slice(0, 700);
      console.error(`Gemini request failed: HTTP ${response.status} — ${safeDetail}`);
      if(response.status===429) throw new Error('AI quota or rate limit reached. Try again later.');
      if(/API key|key not valid|invalid key|API_KEY_INVALID/i.test(safeDetail)) throw new Error('Gemini rejected the API key. Check GEMINI_API_KEY in hosting settings.');
      if(response.status===404) throw new Error('Gemini model not found (HTTP 404). Check GEMINI_MODEL in hosting settings.');
      if(response.status===400 && /model|not found|unsupported/i.test(safeDetail)) throw new Error('Gemini rejected the model. Check GEMINI_MODEL in hosting settings.');
      throw new Error(`Gemini API error (HTTP ${response.status}). See console for provider details.`);
    }
    const body=await response.json();
    const answer=body.candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text || '').join('').trim();
    if(!answer) throw new Error('I couldn’t produce an answer. Try rephrasing your message.');
    conversations.set(key,{at:Date.now(),messages:[...contents,{role:'model',parts:[{text:answer}]}].slice(-12)});
    return answer;
  } catch(error) {
    console.error(`Gemini request exception: ${error.name || 'Error'} — ${String(error.message || error).replace(/[\\r\\n]+/g,' ').slice(0,300)}`);
    if(error.name==='TimeoutError' || error.name==='AbortError') throw new Error('Gemini request timed out. Check hosting network and model settings, then retry.');
    if(error.name==='TypeError' && /fetch|network/i.test(error.message || '')) throw new Error('Could not connect to Gemini API. Check host networking and API key settings.');
    throw error;
  } finally {active.delete(key);}
}
setInterval(()=>{
  const now=Date.now();
  for(const [k,v] of conversations) if(now-v.at>30*60000) conversations.delete(k);
  for(const [k,v] of cooldowns) if(now-v>60000) cooldowns.delete(k);
  while(conversations.size>1000) conversations.delete(conversations.keys().next().value);
},60000).unref();

