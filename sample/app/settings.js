const theme = document.getElementById('theme');
const show = () => { document.documentElement.dataset.theme = theme.value; document.getElementById('now').textContent = `いまの配色: ${theme.selectedOptions[0].text}`; };
theme.value = localStorage.getItem('theme') ?? 'light'; show();
theme.addEventListener('change', () => { localStorage.setItem('theme', theme.value); show(); });
document.getElementById('reset').addEventListener('click', () => { localStorage.removeItem('theme'); theme.value = 'light'; show(); scrollTo({ top: 0, behavior: 'smooth' }); });
