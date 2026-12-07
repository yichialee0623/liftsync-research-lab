// 憑證樣式（共用於測試與發佈腳本）。
// 規則以單字元類別拆開字面值（例如 gh[p]_），因此本檔案本身不會被自己的規則命中，不需要任何檔案特例排除。
export const SECRET_RE = new RegExp([
  'gh[p]_[A-Za-z0-9]{20,}', 'gh[o]_[A-Za-z0-9]{20,}', 'github_pa[t]_[A-Za-z0-9_]{20,}', 'glpa[t]-[A-Za-z0-9_-]{20,}',
  'AKI[A][0-9A-Z]{16}', '-----BEGIN [A-Z ]*PRIVATE KE[Y]', 'xo[x][abp]-[A-Za-z0-9-]{10,}', 's[k]-[A-Za-z0-9]{20,}',
  '(?:pass[w]ord|passw[d]|sec[r]et|api[_-]?ke[y])\\s*[:=]\\s*[\'"][^\'"]{6,}',
].join('|'), 'i');
export const FORBIDDEN_FILE_RE = /(^|\/)(reference|data-private|node_modules)\/|\.(mp4|mov|webm|avi|mkv|pem|key|p12|env)$|(^|\/)\.env/i;
