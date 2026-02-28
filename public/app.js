const runBtn = document.getElementById('runBtn');
const statusText = document.getElementById('statusText');
const saveInfo = document.getElementById('saveInfo');
const limitInput = document.getElementById('limitInput');

const keywordTbody = document.querySelector('#keywordTable tbody');
const noteTbody = document.querySelector('#noteTable tbody');

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function num(v) {
  return Number(v || 0).toLocaleString('zh-CN');
}

function renderKeywords(list) {
  keywordTbody.innerHTML = list
    .map((row, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(row.keyword)}</td>
        <td>${num(row.count)}</td>
        <td>${num(row.maxLike)}</td>
      </tr>
    `)
    .join('');
}

function renderNotes(list) {
  noteTbody.innerHTML = list
    .map((row, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(row.title || '-')}</td>
        <td>${num(row.likeCount)}</td>
        <td>${num(row.collectCount)}</td>
        <td>${num(row.shareCount)}</td>
        <td>${esc(row.publishAt || '-')}</td>
        <td><a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">打开</a></td>
      </tr>
    `)
    .join('');
}

async function runTask() {
  runBtn.disabled = true;
  statusText.textContent = '状态：抓取中（可见窗口模式），请在弹出的 Edge 窗口观察抓取过程...';
  saveInfo.textContent = '';

  const limit = Math.min(Math.max(Number(limitInput.value) || 500, 100), 1000);

  try {
    const resp = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit })
    });

    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.message || '任务执行失败');
    }

    renderKeywords(data.keywords || []);
    renderNotes(data.notes || []);

    statusText.textContent = `状态：完成。输出 ${data.summary.totalNotes} 条（优先方向 ${data.summary.priorityCount} 条），关键词 ${data.summary.keywordCount} 个。`;
    saveInfo.textContent = `已保存目录：${data.summary.savedDir}`;
  } catch (err) {
    statusText.textContent = `状态：失败，${err.message}`;
  } finally {
    runBtn.disabled = false;
  }
}

runBtn.addEventListener('click', runTask);

