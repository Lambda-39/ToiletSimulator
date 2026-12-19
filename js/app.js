(function (ns) {
    'use strict';

    const { SimulationEngine, FixtureOptimizer, Visualizer, ConfigPanel, HelpModal } = ns;

    const THEME_STORAGE_KEY = 'toilet-sim-theme';

    class App {
        constructor() {
            this.initTheme();

            this.engine = new SimulationEngine();
            this.visualizer = new Visualizer('visualizer-container');
            this.helpModal = new HelpModal();
            this.configPanel = new ConfigPanel(this.engine, {
                onStart: this.start.bind(this),
                onStop: this.stop.bind(this),
                onReset: this.reset.bind(this),
                onConfigChange: this.handleConfigChange.bind(this),
                onOptimizerSettingChange: this.handleOptimizerSettingChange.bind(this)
            });

            this.mode = 'simulate';
            this.isRunning = false;
            this.lastFrameTime = 0;
            this.animationFrameId = null;

            this.optRunning = false;
            this.optCancelRequested = false;
            this.lastOptResult = null;
            this.lastOptBaseConfig = null;
            this.selectedCandidateIdx = 0;
            this.candidateStatesCache = new Map();
            this.lastReportConfig = null;
            this.lastReportState = null;

            this.bindGlobalControls();
            this.bindModeControls();
            this.reset();
        }

        initTheme() {
            let saved = null;
            try {
                saved = localStorage.getItem(THEME_STORAGE_KEY);
            } catch (_) {
                saved = null;
            }
            const theme = saved === 'dark' ? 'dark' : 'light';
            this.applyTheme(theme);
        }

        applyTheme(theme) {
            document.documentElement.setAttribute('data-theme', theme);
            const themeBtn = document.getElementById('btn-theme');
            if (themeBtn) {
                const isDark = theme === 'dark';
                themeBtn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
                themeBtn.title = isDark ? 'ライトモードに切り替え' : 'ダークモードに切り替え';
            }
        }

        toggleTheme() {
            const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
            const next = current === 'dark' ? 'light' : 'dark';
            this.applyTheme(next);
            try {
                localStorage.setItem(THEME_STORAGE_KEY, next);
            } catch (_) {
                // ignore storage errors
            }
            if (this.configPanel) {
                this.configPanel.drawDistribution();
                this.configPanel.drawBurstWave();
            }
            if (this.visualizer) {
                const state = (this.mode === 'optimize' && this.lastReportState)
                    ? this.lastReportState
                    : this.engine.getState();
                this.visualizer.renderTimeSeries(state.completedWaits, state.time, state);
            }
        }

        bindGlobalControls() {
            const themeBtn = document.getElementById('btn-theme');
            if (themeBtn) {
                themeBtn.addEventListener('click', () => this.toggleTheme());
            }

            const shareBtn = document.getElementById('btn-share');
            if (shareBtn) {
                shareBtn.addEventListener('click', () => this.copyShareUrl());
            }

            const copyReportBtn = document.getElementById('btn-copy-report');
            if (copyReportBtn) {
                copyReportBtn.addEventListener('click', () => this.copyReportSummary());
            }

            const exportCsvBtn = document.getElementById('btn-export-csv');
            if (exportCsvBtn) {
                exportCsvBtn.addEventListener('click', () => this.exportCsv());
            }

            const printReportBtn = document.getElementById('btn-print-report');
            if (printReportBtn) {
                printReportBtn.addEventListener('click', () => window.print());
            }

            const toggleSidebarBtn = document.getElementById('btn-toggle-sidebar');
            const sidebar = document.getElementById('sidebar-panel');
            if (toggleSidebarBtn && sidebar) {
                toggleSidebarBtn.addEventListener('click', () => {
                    const collapsed = sidebar.classList.toggle('is-collapsed-mobile');
                    toggleSidebarBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
                    toggleSidebarBtn.textContent = collapsed ? '設定を開く' : '設定を閉じる';
                });
            }
        }

        copyShareUrl() {
            const url = this.configPanel.buildShareUrl();
            this.copyTextToClipboard(url, '現在の設定URLをコピーしました');
        }

        copyTextToClipboard(text, successMessage) {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text)
                    .then(() => this.showToast(successMessage))
                    .catch(() => this.fallbackCopyText(text, successMessage));
            } else {
                this.fallbackCopyText(text, successMessage);
            }
        }

        fallbackCopyText(text, successMessage) {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.setAttribute('readonly', '');
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            try {
                document.execCommand('copy');
                this.showToast(successMessage);
            } catch (_) {
                this.showToast('クリップボードへのコピーに失敗しました');
            }
            document.body.removeChild(textarea);
        }

        formatTimeHMS(sec) {
            const h = Math.floor(sec / 3600).toString().padStart(2, '0');
            const m = Math.floor((sec % 3600) / 60).toString().padStart(2, '0');
            const s = Math.floor(sec % 60).toString().padStart(2, '0');
            return `${h}:${m}:${s}`;
        }

        formatWaitDuration(sec) {
            if (!Number.isFinite(sec) || sec <= 0) return '0.0秒';
            return sec >= 60 ? `${(sec / 60).toFixed(1)}分` : `${sec.toFixed(1)}秒`;
        }

        copyReportSummary() {
            const cfg = (this.mode === 'optimize' && this.lastReportConfig) ? this.lastReportConfig : this.configPanel.config;
            const state = (this.mode === 'optimize' && this.lastReportState) ? this.lastReportState : this.engine.getState();
            const waits = state.completedWaits || [];
            const totalFixtures =
                (Number(cfg.maleUrinals) || 0) +
                (Number(cfg.maleStalls) || 0) +
                (Number(cfg.sharedStalls) || 0) +
                (Number(cfg.femaleStalls) || 0);

            const calcGroupStats = (arr) => {
                if (arr.length === 0) return { count: 0, avg: 0, med: 0, p95: 0, max: 0 };
                const sorted = arr.slice().sort((a, b) => a - b);
                const sum = sorted.reduce((acc, v) => acc + v, 0);
                const mid = Math.floor(sorted.length / 2);
                const med = sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
                const p95 = sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1))];
                return {
                    count: sorted.length,
                    avg: sum / sorted.length,
                    med,
                    p95,
                    max: sorted[sorted.length - 1]
                };
            };

            const allDurations = waits.map(w => w.duration);
            const allStats = calcGroupStats(allDurations);
            const zeroWaitRate = waits.length > 0
                ? ((waits.filter(w => w.duration < 1.0).length / waits.length) * 100).toFixed(1)
                : '100.0';
            const withinOneMinRate = waits.length > 0
                ? ((waits.filter(w => w.duration <= 60.0).length / waits.length) * 100).toFixed(1)
                : '--';

            const groups = [
                { label: '男性・小', gender: ns.Gender.MALE, usage: 'LIGHT' },
                { label: '男性・大', gender: ns.Gender.MALE, usage: 'HEAVY' },
                { label: '女性・小', gender: ns.Gender.FEMALE, usage: 'LIGHT' },
                { label: '女性・大', gender: ns.Gender.FEMALE, usage: 'HEAVY' }
            ];

            const groupLines = groups.map(g => {
                const arr = waits
                    .filter(w => w.gender === g.gender && w.usageType === g.usage)
                    .map(w => w.duration);
                const st = calcGroupStats(arr);
                return `- ${g.label}: 平均 ${this.formatWaitDuration(st.avg)} / 中央 ${this.formatWaitDuration(st.med)} / P95 ${this.formatWaitDuration(st.p95)} / 最大 ${this.formatWaitDuration(st.max)} (${st.count}件)`;
            });

            let arrivalCond;
            if (cfg.arrivalPattern === 'burst') {
                const d = ns.SimulationEngine.computeBurstDemand(cfg);
                arrivalCond = `イベント・幕間ラッシュ (${d.burstMin}分間, 施設係数 x${d.freq.toFixed(1)}, 基準回数 小${d.visitsLight}/大${d.visitsHeavy}, 換算 ${(d.perAgentRate * 100).toFixed(1)}% / 大便率 ${(d.heavyProb * 100).toFixed(1)}%)`;
            } else {
                arrivalCond = `定常ポアソン (施設係数 x${Number(cfg.frequencyMultiplier).toFixed(1)}, 基準回数 小${cfg.visitsLightPerDay}/大${cfg.visitsHeavyPerDay})`;
            }

            const lines = [
                '【トイレ混雑シミュレーション 検討サマリー】',
                `経過時間: ${this.formatTimeHMS(state.time)}`,
                `設備構成 (合計 ${totalFixtures}器具): 男子小便器 ${cfg.maleUrinals} / 男子個室 ${cfg.maleStalls} / 共用個室 ${cfg.sharedStalls} / 女子個室 ${cfg.femaleStalls}`,
                `利用者条件: ${cfg.totalAgents}人 (男性 ${cfg.genderRatio}% / 女性 ${100 - cfg.genderRatio}%), 到着パターン: ${arrivalCond}`,
                `利用時間設定: 男小 ${cfg.durationMaleLight}s / 男大 ${cfg.durationMaleHeavy}s / 女小 ${cfg.durationFemaleLight}s / 女大 ${cfg.durationFemaleHeavy}s (交代間隔 小${cfg.intervalUrinal}s / 個室${cfg.intervalStall}s)`,
                '',
                '[全体KPI]',
                `- 累計完了人数: ${state.completedCount}人 (現在待ち: ${state.queues.total}人, 稼働率: ${state.utilization.rate}%)`,
                `- 即時利用率 (待ち<1秒): ${zeroWaitRate}% (1分以内率: ${withinOneMinRate}%)`,
                `- 待ち時間: 平均 ${this.formatWaitDuration(allStats.avg)} / P95 ${this.formatWaitDuration(allStats.p95)} / 最大 ${this.formatWaitDuration(allStats.max)}`,
                '',
                '[区分別待ち時間]',
                ...groupLines
            ];

            this.copyTextToClipboard(lines.join('\n'), '検討サマリーをコピーしました');
        }

        exportCsv() {
            const state = (this.mode === 'optimize' && this.lastReportState) ? this.lastReportState : this.engine.getState();
            const waits = state.completedWaits || [];
            if (waits.length === 0) {
                this.showToast('シミュレーションを実行してから出力してください');
                return;
            }

            const cfg = (this.mode === 'optimize' && this.lastReportConfig) ? this.lastReportConfig : this.configPanel.config;
            let arrivalMeta;
            if (cfg.arrivalPattern === 'burst') {
                const d = ns.SimulationEngine.computeBurstDemand(cfg);
                arrivalMeta = `到着パターン=イベント・幕間ラッシュ,施設係数=${d.freq},基準回数小=${d.visitsLight},基準回数大=${d.visitsHeavy},ラッシュ時間=${d.burstMin}分,換算率=${(d.perAgentRate * 100).toFixed(1)}%,ピーク波形=${cfg.burstShape}`;
            } else {
                arrivalMeta = `到着パターン=定常ポアソン,施設係数=${cfg.frequencyMultiplier},基準回数小=${cfg.visitsLightPerDay},基準回数大=${cfg.visitsHeavyPerDay}`;
            }
            const headerMeta = [
                `# トイレ混雑シミュレーター出力`,
                `# 経過時間=${this.formatTimeHMS(state.time)},男子小便器=${cfg.maleUrinals},男子個室=${cfg.maleStalls},共用個室=${cfg.sharedStalls},女子個室=${cfg.femaleStalls},人数=${cfg.totalAgents},男性比=${cfg.genderRatio}%,${arrivalMeta}`
            ];
            const columns = '発生時刻(秒),性別,用途,待ち時間(秒)';
            const rows = waits.map(w => {
                const g = w.gender === ns.Gender.MALE ? '男性' : '女性';
                const u = w.usageType === 'LIGHT' ? '小' : '大';
                const qTime = Number.isFinite(w.queueTime) ? w.queueTime.toFixed(1) : '0.0';
                const dur = Number.isFinite(w.duration) ? w.duration.toFixed(2) : '0.00';
                return `${qTime},${g},${u},${dur}`;
            });

            const csvContent = '\uFEFF' + [...headerMeta, columns, ...rows].join('\r\n');
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);

            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

            const a = document.createElement('a');
            a.href = url;
            a.download = `toilet-simulation-${stamp}.csv`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);

            this.showToast(`CSVファイルを出力しました (${waits.length}件)`);
        }

        showToast(message) {
            const container = document.getElementById('toast-container');
            if (!container) return;

            const toast = document.createElement('div');
            toast.className = 'toast-item';
            toast.textContent = message;
            container.appendChild(toast);

            requestAnimationFrame(() => {
                toast.classList.add('show');
            });

            setTimeout(() => {
                toast.classList.remove('show');
                setTimeout(() => {
                    if (toast.parentNode) toast.parentNode.removeChild(toast);
                }, 250);
            }, 2400);
        }

        handleConfigChange(config) {
            if (!this.isRunning && this.engine.currentTime === 0) {
                this.engine.init(config);
                this.visualizer.setup(this.engine.toilets);
                this.visualizer.render(this.engine.getState(), true);
            }
        }

        start(config) {
            if (this.isRunning) return;

            if (this.engine.currentTime === 0) {
                this.engine.init(config);
                this.visualizer.setup(this.engine.toilets);
            }

            this.lastReportConfig = null;
            this.lastReportState = null;
            this.isRunning = true;
            this.lastFrameTime = performance.now();
            this.loop();
        }

        stop() {
            this.isRunning = false;
            if (this.animationFrameId !== null) {
                cancelAnimationFrame(this.animationFrameId);
                this.animationFrameId = null;
            }
        }

        reset() {
            this.stop();
            this.lastReportConfig = null;
            this.lastReportState = null;
            this.configPanel.isCompleted = false;
            this.engine.init(this.configPanel.config);
            this.visualizer.setSpeed(this.configPanel.config.speed);
            this.visualizer.setup(this.engine.toilets);
            const state = this.engine.getState();
            this.visualizer.render(state, true);
            this.configPanel.updateTime(0, state.queues.total);
            this.configPanel.updateButtonState();

            const resultsCtx = document.getElementById('step-results-context');
            if (resultsCtx) {
                resultsCtx.textContent = '';
                resultsCtx.hidden = true;
            }
        }

        loop() {
            if (!this.isRunning) return;

            const now = performance.now();
            const deltaTimeMs = Math.min(now - this.lastFrameTime, 100);
            this.lastFrameTime = now;

            const speed = Number(this.configPanel.config.speed) || 100;
            this.visualizer.setSpeed(speed);

            const simDelta = (deltaTimeMs / 1000) * speed;
            this.engine.tick(simDelta);

            const state = this.engine.getState();
            if (state.arrivalPattern === 'burst' && state.burstTotal > 0 && state.isBurstDone) {
                this.stop();
                this.configPanel.isRunning = false;
                this.configPanel.isCompleted = true;
                this.visualizer.render(state, true);
                this.configPanel.updateTime(state.time, state.queues.total);
                this.configPanel.updateButtonState();
                this.showToast('ラッシュシミュレーションが完了しました');
                return;
            }

            this.visualizer.render(state, false);
            this.configPanel.updateTime(state.time, state.queues.total);

            this.animationFrameId = requestAnimationFrame(this.loop.bind(this));
        }

        handleOptimizerSettingChange() {
            if (this.mode === 'optimize' && this.lastOptResult && !this.optRunning) {
                const statusBadge = document.getElementById('opt-status-badge');
                if (statusBadge) {
                    statusBadge.classList.remove('is-running', 'is-done');
                    statusBadge.classList.add('is-paused');
                    statusBadge.textContent = '条件変更あり（要再探索）';
                }
            }
        }

        bindModeControls() {
            document.querySelectorAll('#mode-switcher .mode-tab').forEach(tab => {
                tab.addEventListener('click', () => {
                    const mode = tab.dataset.mode;
                    if (mode === 'simulate' || mode === 'optimize') {
                        this.setMode(mode);
                    }
                });
            });

            const runOptBtn = document.getElementById('btn-run-optimize');
            if (runOptBtn) {
                runOptBtn.addEventListener('click', () => this.runOptimization());
            }

            const cancelOptBtn = document.getElementById('btn-cancel-optimize');
            if (cancelOptBtn) {
                cancelOptBtn.addEventListener('click', () => {
                    this.optCancelRequested = true;
                });
            }

            const applyOptBtn = document.getElementById('btn-apply-optimal');
            if (applyOptBtn) {
                applyOptBtn.addEventListener('click', () => {
                    if (!this.lastOptResult || !this.lastOptResult.best) return;
                    this.applyCandidateAndOpenSim(this.lastOptResult.best.counts);
                });
            }

            const copyOptBtn = document.getElementById('btn-copy-opt-result');
            if (copyOptBtn) {
                copyOptBtn.addEventListener('click', () => this.copyOptimizationResult());
            }
        }

        setMode(mode) {
            if (this.mode === mode) return;

            if (this.mode === 'simulate' && this.isRunning) {
                this.stop();
                this.configPanel.isRunning = false;
                this.configPanel.updateButtonState();
            }
            if (this.mode === 'optimize' && this.optRunning) {
                this.optCancelRequested = true;
            }

            this.mode = mode;
            const isOpt = mode === 'optimize';

            document.querySelectorAll('#mode-switcher .mode-tab').forEach(tab => {
                const active = tab.dataset.mode === mode;
                tab.classList.toggle('active', active);
                tab.setAttribute('aria-selected', active ? 'true' : 'false');
            });

            const cardNormal = document.getElementById('card-facility-normal');
            const cardOpt = document.getElementById('card-optimizer-settings');
            const viewNormal = document.getElementById('sim-normal-view');
            const viewOpt = document.getElementById('sim-optimizer-view');
            const simTitle = document.getElementById('step-sim-title');

            if (cardNormal) cardNormal.hidden = isOpt;
            if (cardOpt) cardOpt.hidden = !isOpt;
            if (viewNormal) viewNormal.hidden = isOpt;
            if (viewOpt) viewOpt.hidden = !isOpt;

            if (simTitle) {
                simTitle.textContent = isOpt ? '器具数最適化' : 'シミュレーション';
            }

            if (isOpt) {
                this.configPanel.setMode('optimize');
                this.configPanel.syncOptSharedStalls();
                this.configPanel.updateOptimizerConditionSummary();
                this.configPanel.setInputsLocked(false);
                if (this.lastOptResult) {
                    this.selectOptimizationCandidate(this.selectedCandidateIdx, true);
                }
            } else {
                this.configPanel.setMode('simulate');
                this.configPanel.setInputsLocked(this.configPanel.isLocked());
                const resultsCtx = document.getElementById('step-results-context');
                if (resultsCtx) {
                    resultsCtx.textContent = '';
                    resultsCtx.hidden = true;
                }
                if (this.engine.currentTime === 0) {
                    this.reset();
                } else {
                    const state = this.engine.getState();
                    this.visualizer.render(state, true);
                }
            }
        }

        async runOptimization() {
            if (this.optRunning) return;

            this.optRunning = true;
            this.optCancelRequested = false;
            this.configPanel.setOptimizerBusy(true);

            const runBtn = document.getElementById('btn-run-optimize');
            const cancelBtn = document.getElementById('btn-cancel-optimize');
            const statusBadge = document.getElementById('opt-status-badge');
            const progressArea = document.getElementById('opt-progress-area');
            const progressFill = document.getElementById('opt-progress-fill');
            const progressText = document.getElementById('opt-progress-text');

            if (runBtn) runBtn.disabled = true;
            if (cancelBtn) cancelBtn.hidden = false;
            if (progressArea) progressArea.hidden = false;
            if (progressFill) progressFill.style.width = '5%';
            if (progressText) progressText.textContent = '探索を開始しています...';
            if (statusBadge) {
                statusBadge.classList.remove('is-paused', 'is-done');
                statusBadge.classList.add('is-running');
                statusBadge.textContent = '探索中';
            }

            const baseConfig = Object.assign({}, this.configPanel.config);
            const optOptions = {
                sharedStalls: baseConfig.sharedStalls,
                maxWaitSeconds: this.configPanel.optConfig.maxWaitSeconds,
                metric: this.configPanel.optConfig.metric,
                precision: this.configPanel.optConfig.precision,
                maxFixturesPerType: this.configPanel.optConfig.maxFixturesPerType
            };

            try {
                const result = await FixtureOptimizer.optimize(baseConfig, optOptions, {
                    onProgress: (info) => {
                        if (progressFill) progressFill.style.width = `${info.percent}%`;
                        if (progressText) progressText.textContent = `${info.phase}（評価回数: ${info.evalCount}回）`;
                    },
                    shouldCancel: () => this.optCancelRequested
                });

                this.lastOptResult = result;
                this.lastOptBaseConfig = baseConfig;
                this.candidateStatesCache.clear();
                this.candidateStatesCache.set(0, result.representativeState);

                this.renderOptimizationResult(result);
                this.selectOptimizationCandidate(0, true);

                if (statusBadge) {
                    statusBadge.classList.remove('is-running');
                    statusBadge.classList.toggle('is-done', !!result.achieved);
                    statusBadge.classList.toggle('is-paused', !result.achieved);
                    statusBadge.textContent = result.achieved ? '探索完了' : '上限未達';
                }
            } catch (err) {
                if (err && err.message === 'OPTIMIZER_CANCELLED') {
                    if (statusBadge) {
                        statusBadge.classList.remove('is-running', 'is-done');
                        statusBadge.classList.add('is-paused');
                        statusBadge.textContent = '中止';
                    }
                    if (progressText) progressText.textContent = '探索を中止しました';
                    this.showToast('最適化探索を中止しました');
                } else {
                    if (statusBadge) {
                        statusBadge.classList.remove('is-running', 'is-paused', 'is-done');
                        statusBadge.textContent = 'エラー';
                    }
                    this.showToast('最適化処理でエラーが発生しました');
                }
            } finally {
                this.optRunning = false;
                this.configPanel.setOptimizerBusy(false);
                if (runBtn) runBtn.disabled = false;
                if (cancelBtn) cancelBtn.hidden = true;
            }
        }

        renderOptimizationResult(result) {
            const placeholder = document.getElementById('opt-placeholder');
            const content = document.getElementById('opt-result-content');
            const achieveBadge = document.getElementById('opt-achieve-badge');
            const evalSummary = document.getElementById('opt-eval-summary');
            const metricsEl = document.getElementById('opt-group-metrics');
            const tbody = document.getElementById('opt-candidates-body');

            if (placeholder) placeholder.hidden = true;
            if (content) content.hidden = false;

            const best = result.best;
            if (achieveBadge) {
                achieveBadge.textContent = result.achieved ? '目標達成' : '上限内で未達成（最大構成を表示）';
                achieveBadge.classList.toggle('is-unmet', !result.achieved);
            }
            if (evalSummary) {
                evalSummary.textContent = `評価構成数: ${result.evalCount}通り / 最悪区分(複数試行平均): ${this.formatWaitDuration(best.worstMetric)} / 即時利用率: ${best.zeroWaitRate.toFixed(1)}%`;
            }

            const setTxt = (id, txt) => {
                const el = document.getElementById(id);
                if (el) el.textContent = txt;
            };
            setTxt('opt-res-urinals', `${best.counts.maleUrinals}個`);
            setTxt('opt-res-male-stalls', `${best.counts.maleStalls}個`);
            setTxt('opt-res-shared-stalls', `${best.counts.sharedStalls}個`);
            setTxt('opt-res-female-stalls', `${best.counts.femaleStalls}個`);
            setTxt('opt-res-total', `${best.totalFixtures}器具`);

            if (metricsEl) {
                const groupDefs = [
                    { key: 'male-light', label: '男性・小', dot: 'dot-male-light' },
                    { key: 'male-heavy', label: '男性・大', dot: 'dot-male-heavy' },
                    { key: 'female-light', label: '女性・小', dot: 'dot-female-light' },
                    { key: 'female-heavy', label: '女性・大', dot: 'dot-female-heavy' }
                ];
                metricsEl.innerHTML = groupDefs.map(g => {
                    const v = best.groupMetrics[g.key];
                    const valTxt = v !== null ? this.formatWaitDuration(v) : '対象なし';
                    const over = v !== null && v > result.options.maxWaitSeconds;
                    return `<span class="opt-metric-pill ${over ? 'is-over' : ''}"><i class="dot ${g.dot}"></i>${g.label}: <strong>${valTxt}</strong></span>`;
                }).join('');
            }

            if (tbody) {
                tbody.innerHTML = '';
                result.candidates.forEach((cand, idx) => {
                    const tr = document.createElement('tr');
                    tr.dataset.candIdx = String(idx);
                    if (idx === 0) tr.classList.add('is-best-row', 'is-selected-row');
                    tr.innerHTML = `
                        <td>${cand.counts.maleUrinals}個</td>
                        <td>${cand.counts.maleStalls}個</td>
                        <td>${cand.counts.sharedStalls}個</td>
                        <td>${cand.counts.femaleStalls}個</td>
                        <td><strong>${cand.totalFixtures}器具</strong></td>
                        <td>${this.formatWaitDuration(cand.worstMetric)}</td>
                        <td>${cand.zeroWaitRate.toFixed(1)}%</td>
                        <td class="opt-action-cell">
                            <div class="opt-action-group">
                                <button type="button" class="btn btn-secondary btn-xs opt-compare-row" aria-pressed="${idx === 0 ? 'true' : 'false'}">${idx === 0 ? '✓ ③表示中' : '③で比較'}</button>
                                <button type="button" class="btn btn-secondary btn-xs opt-apply-row">適用</button>
                            </div>
                        </td>
                    `;

                    tr.addEventListener('click', (e) => {
                        if (e.target && e.target.closest('.opt-apply-row')) return;
                        this.selectOptimizationCandidate(idx, false);
                    });

                    const applyBtn = tr.querySelector('.opt-apply-row');
                    if (applyBtn) {
                        applyBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            this.applyCandidateAndOpenSim(cand.counts);
                        });
                    }
                    tbody.appendChild(tr);
                });
            }
        }

        selectOptimizationCandidate(idx, silent) {
            if (!this.lastOptResult || !this.lastOptResult.candidates || !this.lastOptResult.candidates[idx]) return;
            const cand = this.lastOptResult.candidates[idx];
            const baseConfig = this.lastOptBaseConfig || this.configPanel.config;
            this.selectedCandidateIdx = idx;

            let repState = this.candidateStatesCache.get(idx);
            if (!repState) {
                repState = FixtureOptimizer.buildRepresentativeState(baseConfig, cand.counts, this.lastOptResult.options);
                this.candidateStatesCache.set(idx, repState);
            }

            this.lastReportConfig = Object.assign({}, baseConfig, cand.counts);
            this.lastReportState = repState;
            this.visualizer.renderStatsOnly(repState);

            const tbody = document.getElementById('opt-candidates-body');
            if (tbody) {
                tbody.querySelectorAll('tr').forEach((tr, rowIdx) => {
                    const selected = rowIdx === idx;
                    tr.classList.toggle('is-selected-row', selected);
                    const compBtn = tr.querySelector('.opt-compare-row');
                    if (compBtn) {
                        compBtn.textContent = selected ? '✓ ③表示中' : '③で比較';
                        compBtn.setAttribute('aria-pressed', selected ? 'true' : 'false');
                    }
                });
            }

            const resultsCtx = document.getElementById('step-results-context');
            if (resultsCtx) {
                const c = cand.counts;
                const prefix = idx === 0 ? '推奨案' : `代替案${idx + 1}`;
                resultsCtx.textContent = `${prefix}（小便${c.maleUrinals} / 男個${c.maleStalls} / 共用${c.sharedStalls} / 女個${c.femaleStalls}・代表1試行の全体集計）`;
                resultsCtx.hidden = false;
            }

            if (!silent) {
                const c = cand.counts;
                this.showToast(`③ 結果を「小便${c.maleUrinals} / 男個${c.maleStalls} / 共用${c.sharedStalls} / 女個${c.femaleStalls}」に切り替えました`);
            }
        }

        applyCandidateAndOpenSim(counts) {
            this.configPanel.applyOptimizedCounts(counts);
            this.setMode('simulate');
            this.reset();
            this.showToast(`推奨構成（合計 ${counts.maleUrinals + counts.maleStalls + counts.sharedStalls + counts.femaleStalls}器具）を適用しました`);
        }

        copyOptimizationResult() {
            if (!this.lastOptResult || !this.lastOptResult.best) {
                this.showToast('先に最適化を実行してください');
                return;
            }
            const r = this.lastOptResult;
            const b = r.best;
            const cfg = this.lastOptBaseConfig || this.configPanel.config;
            const metricLabels = { p95: 'P95', avg: '平均', max: '最大' };
            const mLabel = metricLabels[r.options.metric] || 'P95';

            let arrivalTxt;
            if (cfg.arrivalPattern === 'burst') {
                const d = ns.SimulationEngine.computeBurstDemand(cfg);
                arrivalTxt = `イベント・幕間ラッシュ (${d.burstMin}分, 施設係数 x${d.freq.toFixed(1)}, 換算 ${(d.perAgentRate * 100).toFixed(1)}%, 大便率 ${(d.heavyProb * 100).toFixed(1)}%)`;
            } else {
                arrivalTxt = `定常ポアソン (施設係数 x${Number(cfg.frequencyMultiplier).toFixed(1)}, 基準回数 小${cfg.visitsLightPerDay}/大${cfg.visitsHeavyPerDay})`;
            }

            const lines = [
                '【トイレ器具数最適化 結果サマリー】',
                `判定: ${r.achieved ? '目標達成' : '上限内で未達成'} (目標: ${mLabel} ${r.options.maxWaitSeconds}秒以内, 共用個室: ${r.options.sharedStalls}個固定)`,
                `利用者条件: ${cfg.totalAgents}人 (男性 ${cfg.genderRatio}% / 女性 ${100 - cfg.genderRatio}%), ${arrivalTxt}`,
                '',
                `[推奨最小構成] 合計 ${b.totalFixtures}器具`,
                `- 男子小便器: ${b.counts.maleUrinals}個`,
                `- 男子個室: ${b.counts.maleStalls}個`,
                `- 共用個室(固定): ${b.counts.sharedStalls}個`,
                `- 女子個室: ${b.counts.femaleStalls}個`,
                `- 最悪区分 ${mLabel}: ${this.formatWaitDuration(b.worstMetric)} / 即時利用率: ${b.zeroWaitRate.toFixed(1)}%`
            ];

            if (r.candidates && r.candidates.length > 1) {
                lines.push('');
                lines.push('[代替候補一覧]');
                r.candidates.forEach((c, idx) => {
                    const tag = idx === 0 ? '推奨' : `代替${idx}`;
                    lines.push(`- ${tag}: 小便${c.counts.maleUrinals} / 男個${c.counts.maleStalls} / 共用${c.counts.sharedStalls} / 女個${c.counts.femaleStalls} (計${c.totalFixtures}器具, 最悪 ${this.formatWaitDuration(c.worstMetric)}, 即時 ${c.zeroWaitRate.toFixed(1)}%)`);
                });
            }

            this.copyTextToClipboard(lines.join('\n'), '最適化結果をコピーしました');
        }
    }

    window.addEventListener('DOMContentLoaded', () => {
        ns.app = new App();
    });
})(window.ToiletSim = window.ToiletSim || {});
