import { ConverterBuilder, CustomConverter, type ConverterFunction } from 'opencc-js/core';
import * as cn2tPreset from 'opencc-js/preset/cn2t';

const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CACHE_LIMIT = 4096;

/**
 * Post-processing dictionary applied after OpenCC `cn -> twp` so Crossnode's
 * Traditional Chinese UI matches natural Taiwan software terminology.
 */
const CROSSNODE_ZH_TW_OVERRIDES: readonly (readonly [string, string])[] = [
  ['許可權', '權限'],
  ['賬號', '帳號'],
  ['賬戶', '帳戶'],
  ['引數', '參數'],
  ['只讀', '唯讀'],
  ['回收站', '資源回收筒'],
  ['退出登入', '登出'],
  ['超時', '逾時'],
  ['程式碼塊', '程式碼區塊'],
  ['反饋', '回饋'],
  ['臺詞', '台詞'],
  ['配置檔案', '設定檔'],
  ['設定檔案', '設定檔'],
  ['安裝包', '安裝程式'],
  ['併發', '並行'],
  ['滾動', '捲動'],
  ['響應', '回應'],
  ['歸檔', '封存'],
  ['檢測', '偵測'],
  ['當前', '目前'],
  ['側欄', '側邊欄'],
  ['彈窗', '彈出視窗'],
  ['後台', '背景'],
  ['重連', '重新連線'],
  ['斷開連線', '中斷連線'],
  ['已斷開', '已中斷連線'],
  ['終端機', '終端機'],
  ['終端', '終端機'],
  ['連接埠', '連接埠'],
  ['埠號', '連接埠號'],
  ['埠', '連接埠'],
  ['內測激活', '內測啟用'],
  ['激活碼', '啟用碼'],
  ['激活此裝置', '啟用此裝置'],
  ['激活此設備', '啟用此裝置'],
  ['激活成功', '啟用成功'],
  ['已激活', '已啟用'],
  ['本地節點', '本機節點'],
  ['本地憑證', '本機憑證'],
  ['本地認證', '本機認證'],
  ['本地檔案', '本機檔案'],
  ['本地路徑', '本機路徑'],
  ['本地目錄', '本機目錄'],
  ['本地快取', '本機快取'],
  ['本地環境', '本機環境'],
  ['本地工作區', '本機工作區'],
  ['本地執行', '本機執行'],
  ['本地服務', '本機服務'],
  ['本地瀏覽器', '本機瀏覽器'],
  ['本地命令', '本機命令'],
  ['本地安裝', '本機安裝'],
  ['本地程序', '本機處理程序'],
  ['本地連接埠', '本機連接埠'],
  ['本地埠', '本機連接埠'],
  ['本地模式', '本機模式'],
  ['本地代理', '本機代理'],
  ['本地權限', '本機權限'],
  ['本地許可權', '本機權限'],
  ['本地倉庫', '本機倉庫'],
  ['本地分支', '本機分支'],
  ['本地啟動', '本機啟動'],
  ['本地預覽', '本機預覽'],
  ['本地裝置', '本機裝置'],
  ['本地電腦', '本機電腦'],
  ['本地機器', '本機機器'],
  ['本地資料', '本機資料'],
  ['本地儲存', '本機儲存'],
  ['從本地', '從本機'],
  ['在本地', '在本機'],
  ['到本地', '到本機'],
  ['與本地', '與本機'],
];

let baseConverter: ConverterFunction | null = null;
let polishConverter: ConverterFunction | null = null;
const cache = new Map<string, string>();

function ensureConverters(): { base: ConverterFunction; polish: ConverterFunction } {
  if (!baseConverter || !polishConverter) {
    baseConverter = ConverterBuilder(cn2tPreset)({ from: 'cn', to: 'twp' });
    polishConverter = CustomConverter(CROSSNODE_ZH_TW_OVERRIDES);
  }
  return { base: baseConverter, polish: polishConverter };
}

/**
 * Converts Simplified Chinese application UI strings to Traditional Chinese (`zh-TW`).
 * Lazy-initialized so `zh-CN` and `en` sessions pay zero startup cost.
 * Never feed user-authored content or model replies into this function.
 */
export function toTraditionalZh(text: string): string {
  if (!text || !HAN_RE.test(text)) return text;
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const { base, polish } = ensureConverters();
  const converted = polish(base(text));
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(text, converted);
  return converted;
}
