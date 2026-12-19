(function (ns) {
    'use strict';

    const { ToiletType, Gender, ToiletState } = ns;

    const CATEGORIES = [
        { key: 'male-light', label: '男性・小', cssVar: '--color-male-light' },
        { key: 'male-heavy', label: '男性・大', cssVar: '--color-male-heavy' },
        { key: 'female-light', label: '女性・小', cssVar: '--color-female-light' },
        { key: 'female-heavy', label: '女性・大', cssVar: '--color-female-heavy' }
    ];

    class Visualizer {
        constructor(containerId) {
            this.container = document.getElementById(containerId);
            this.canvasWrapper = document.getElementById('canvas-wrapper');
            this.timeSeriesCanvas = document.getElementById('time-series-canvas');
            this.ctxTS = this.timeSeriesCanvas ? this.timeSeriesCanvas.getContext('2d') : null;

            this.toiletElements = new Map();
            this.queueElements = {};
            this.queueSignatures = {};
            this.zoneMetaElements = {};
            this.prevOccupiedBy = new Map();

            this.activeFlyers = new Set();
            this.flyerTimers = new Set();
            this.currentSpeed = 100;

            this.histogramScaleMode = 'local'; // 'local' | 'shared'
            this.timeSeriesMode = 'smooth'; // 'smooth' | 'detail'
            this.visibleSeries = {
                'male-light': true,
                'male-heavy': true,
                'female-light': true,
                'female-heavy': true
            };

            this.lastStatsRenderAt = 0;
            this.lastRenderedCompletedCount = -1;
            this.latestState = null;

            this.bindInteractiveControls();
            this.setupResizeObserver();
        }

        setSpeed(speed) {
            this.currentSpeed = Number(speed) || 100;
        }

        bindInteractiveControls() {
            const scaleToggle = document.getElementById('hist-scale-toggle');
            if (scaleToggle) {
                scaleToggle.querySelectorAll('button[data-scale]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const mode = btn.dataset.scale;
                        if (mode !== 'local' && mode !== 'shared') return;
                        this.histogramScaleMode = mode;
                        scaleToggle.querySelectorAll('button[data-scale]').forEach(b => {
                            const active = b.dataset.scale === mode;
                            b.classList.toggle('active', active);
                            b.setAttribute('aria-pressed', active ? 'true' : 'false');
                        });
                        if (this.latestState) {
                            this.renderStats(this.latestState.completedWaits);
                        }
                    });
                });
            }

            const tsLegend = document.getElementById('ts-legend');
            if (tsLegend) {
                tsLegend.querySelectorAll('button[data-series]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const key = btn.dataset.series;
                        if (!Object.prototype.hasOwnProperty.call(this.visibleSeries, key)) return;
                        this.visibleSeries[key] = !this.visibleSeries[key];
                        btn.classList.toggle('is-hidden', !this.visibleSeries[key]);
                        btn.setAttribute('aria-pressed', this.visibleSeries[key] ? 'true' : 'false');
                        if (this.latestState) {
                            this.renderTimeSeries(this.latestState.completedWaits, this.latestState.time);
                        }
                    });
                });
            }

            const tsSmoothToggle = document.getElementById('ts-smooth-toggle');
            if (tsSmoothToggle) {
                tsSmoothToggle.querySelectorAll('button[data-smooth]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const mode = btn.dataset.smooth;
                        if (mode !== 'smooth' && mode !== 'detail') return;
                        this.timeSeriesMode = mode;
                        tsSmoothToggle.querySelectorAll('button[data-smooth]').forEach(b => {
                            const active = b.dataset.smooth === mode;
                            b.classList.toggle('active', active);
                            b.setAttribute('aria-pressed', active ? 'true' : 'false');
                        });
                        if (this.latestState) {
                            this.renderTimeSeries(this.latestState.completedWaits, this.latestState.time);
                        }
                    });
                });
            }
        }

        setupResizeObserver() {
            if (!this.timeSeriesCanvas || typeof ResizeObserver === 'undefined') return;
            const ro = new ResizeObserver(() => {
                if (this.latestState) {
                    this.renderTimeSeries(this.latestState.completedWaits, this.latestState.time);
                } else {
                    this.renderTimeSeries([], 0);
                }
            });
            ro.observe(this.timeSeriesCanvas);
        }

        clearAnimations() {
            this.flyerTimers.forEach(timerId => clearTimeout(timerId));
            this.flyerTimers.clear();
            this.activeFlyers.forEach(el => {
                if (el && el.parentNode) el.parentNode.removeChild(el);
            });
            this.activeFlyers.clear();
        }

        setup(toilets) {
            this.clearAnimations();
            if (!this.canvasWrapper) return;

            this.canvasWrapper.innerHTML = '';
            this.toiletElements.clear();
            this.prevOccupiedBy.clear();
            this.queueElements = {};
            this.queueSignatures = {};
            this.zoneMetaElements = {};
            this.lastRenderedCompletedCount = -1;
            this.lastStatsRenderAt = 0;

            const layout = document.createElement('div');
            layout.className = 'visualizer-layout';

            const zones = [
                { type: ToiletType.MALE_URINAL, label: '男性小', badgeClass: 'badge-male-light', subClass: 'urinal' },
                { type: ToiletType.MALE_STALL, label: '男性個室', badgeClass: 'badge-male-heavy', subClass: 'stall' },
                { type: ToiletType.SHARED_STALL, label: '共用個室', badgeClass: 'badge-shared', subClass: 'shared' },
                { type: ToiletType.FEMALE_STALL, label: '女性個室', badgeClass: 'badge-female', subClass: 'stall' }
            ];

            zones.forEach(z => {
                const filtered = toilets.filter(t => t.type === z.type);
                layout.appendChild(this.createZone(z, filtered));
            });

            this.canvasWrapper.appendChild(layout);
            toilets.forEach(t => this.prevOccupiedBy.set(t.id, t.occupied));

            this.setupHistogramSkeleton();
        }

        createZone(zoneDef, filteredToilets) {
            const zone = document.createElement('section');
            zone.className = 'zone';
            zone.dataset.zoneType = zoneDef.type;

            const header = document.createElement('div');
            header.className = 'zone-header';

            const titleWrap = document.createElement('div');
            titleWrap.className = 'zone-title-wrap';

            const badge = document.createElement('span');
            badge.className = `zone-badge ${zoneDef.badgeClass}`;
            badge.textContent = zoneDef.label;

            const utilEl = document.createElement('span');
            utilEl.className = 'zone-util';
            utilEl.textContent = `0 / ${filteredToilets.length} 使用中`;

            titleWrap.appendChild(badge);
            titleWrap.appendChild(utilEl);

            const waitPill = document.createElement('span');
            waitPill.className = 'zone-wait-pill';
            if (zoneDef.type === ToiletType.SHARED_STALL) {
                waitPill.classList.add('is-shared-guide');
                waitPill.textContent = '先着案内';
            } else {
                waitPill.textContent = '待ち 0人';
            }

            header.appendChild(titleWrap);
            header.appendChild(waitPill);
            zone.appendChild(header);

            const body = document.createElement('div');
            body.className = 'zone-body';

            const toiletArea = document.createElement('div');
            toiletArea.className = 'toilet-area';

            if (filteredToilets.length === 0) {
                const emptyNote = document.createElement('div');
                emptyNote.className = 'toilet-empty-note';
                emptyNote.textContent = '設備なし';
                toiletArea.appendChild(emptyNote);
            } else {
                const row = document.createElement('div');
                row.className = 'toilet-grid';
                filteredToilets.forEach(t => {
                    row.appendChild(this.createToiletEl(t, zoneDef.subClass));
                });
                toiletArea.appendChild(row);
            }

            body.appendChild(toiletArea);
            if (zoneDef.type === ToiletType.SHARED_STALL) {
                const note = document.createElement('div');
                note.className = 'shared-queue-note';
                note.textContent = '男女個室待ち列の先頭から、より長く待っている方を自動で案内します';
                body.appendChild(note);
            } else {
                const queueEl = this.createQueueEl(zoneDef.type);
                body.appendChild(queueEl);
            }
            zone.appendChild(body);

            this.zoneMetaElements[zoneDef.type] = { utilEl, waitPill, total: filteredToilets.length };
            return zone;
        }

        createToiletEl(t, subClass) {
            const el = document.createElement('div');
            el.className = `toilet ${subClass}`;
            el.id = `toilet-${t.id}`;

            const statusLabel = document.createElement('span');
            statusLabel.className = 'toilet-status-label';
            statusLabel.textContent = '空';

            const agent = document.createElement('div');
            agent.className = 'agent-inside hidden';

            const progressBar = document.createElement('div');
            progressBar.className = 'usage-bar';
            const progressFill = document.createElement('div');
            progressFill.className = 'usage-bar-fill';
            progressBar.appendChild(progressFill);

            el.appendChild(statusLabel);
            el.appendChild(agent);
            el.appendChild(progressBar);

            this.toiletElements.set(t.id, {
                dom: el,
                statusLabel,
                bar: progressFill,
                agentInside: agent
            });
            return el;
        }

        createQueueEl(type) {
            const el = document.createElement('div');
            el.className = 'queue-area';
            el.id = `queue-vis-${type}`;
            this.queueElements[type] = el;
            return el;
        }

        setupHistogramSkeleton() {
            const statsContainer = document.getElementById('stats-charts');
            if (!statsContainer) return;
            statsContainer.innerHTML = '';

            const BUCKET_SIZE = 30;
            const MAX_BUCKETS = 16;

            CATEGORIES.forEach(cat => {
                const group = document.createElement('div');
                group.className = 'chart-group';
                group.innerHTML = `
                    <div class="chart-title">
                        <span>${cat.label}</span>
                        <span class="chart-scale-label" id="scale-${cat.key}">縦軸: 人数 (最大 5人)</span>
                    </div>
                    <div class="histogram" id="hist-${cat.key}"></div>
                    <div class="hist-axis-x">横軸: 待ち時間 (秒)</div>
                    <div class="stats-info" id="info-${cat.key}">平均: 0.0秒 (中央: 0.0秒 / 最大: 0.0秒)</div>
                `;
                statsContainer.appendChild(group);

                const hist = group.querySelector(`#hist-${cat.key}`);
                for (let i = 0; i < MAX_BUCKETS; i++) {
                    const barContainer = document.createElement('div');
                    barContainer.className = 'bar-container';

                    const bar = document.createElement('div');
                    bar.className = `bar ${cat.key}`;
                    bar.style.height = '0%';
                    bar.dataset.count = '0';

                    const label = document.createElement('div');
                    label.className = 'bar-label';
                    label.textContent = i === MAX_BUCKETS - 1 ? `${i * BUCKET_SIZE}+` : `${i * BUCKET_SIZE}`;

                    barContainer.appendChild(bar);
                    barContainer.appendChild(label);
                    hist.appendChild(barContainer);
                }
            });
        }

        render(state, forceStats) {
            this.latestState = state;

            // 1. 飛行アニメーション判定
            state.toilets.forEach(t => {
                const wasOccupied = this.prevOccupiedBy.get(t.id) || false;
                if (!wasOccupied && t.occupied) {
                    let sourceQueueType = t.type;
                    if (t.type === ToiletType.SHARED_STALL) {
                        sourceQueueType = t.agentGender === Gender.MALE
                            ? ToiletType.MALE_STALL
                            : ToiletType.FEMALE_STALL;
                    }
                    this.animateEntry(sourceQueueType, t.id, t.agentGender, t.agentUsageType);
                }
                this.prevOccupiedBy.set(t.id, t.occupied);
            });

            // 2. 各トイレ状態の更新
            state.toilets.forEach(t => {
                const view = this.toiletElements.get(t.id);
                if (!view) return;

                if (t.state === ToiletState.OCCUPIED) {
                    view.dom.classList.add('occupied');
                    view.dom.classList.remove('cleanup');
                    view.statusLabel.textContent = '使用中';
                    view.bar.style.width = `${Math.round(t.progress * 100)}%`;

                    const usageClass = t.agentUsageType === 'LIGHT' ? 'light' : 'heavy';
                    const genderClass = t.agentGender === Gender.MALE ? 'male' : 'female';
                    view.agentInside.className = `agent-inside ${genderClass} ${usageClass}`;
                    view.agentInside.textContent = t.agentUsageType === 'LIGHT' ? '小' : '大';

                    if (view.dom.classList.contains('flying-agent-target-hidden')) {
                        view.agentInside.classList.add('hidden');
                    } else {
                        view.agentInside.classList.remove('hidden');
                    }
                } else if (t.state === ToiletState.CLEANING) {
                    view.dom.classList.remove('occupied', 'flying-agent-target-hidden');
                    view.dom.classList.add('cleanup');
                    view.statusLabel.textContent = '交代';
                    view.bar.style.width = `${Math.round((t.cooldownProgress || 0) * 100)}%`;
                    view.agentInside.className = 'agent-inside hidden';
                    view.agentInside.textContent = '';
                } else {
                    view.dom.classList.remove('occupied', 'cleanup', 'flying-agent-target-hidden');
                    view.statusLabel.textContent = '空';
                    view.bar.style.width = '0%';
                    view.agentInside.className = 'agent-inside hidden';
                    view.agentInside.textContent = '';
                }
            });

            // 3. 各ゾーンヘッダー（稼働率・待ち人数）更新
            const queueCountMap = {
                [ToiletType.MALE_URINAL]: state.queues.maleUrinal,
                [ToiletType.MALE_STALL]: state.queues.maleStall,
                [ToiletType.FEMALE_STALL]: state.queues.femaleStall
            };

            Object.keys(this.zoneMetaElements).forEach(type => {
                const meta = this.zoneMetaElements[type];
                const u = state.utilization && state.utilization.byType ? state.utilization.byType[type] : null;
                if (u && meta.utilEl) {
                    meta.utilEl.textContent = u.total > 0
                        ? `${u.occupied} / ${u.total} 使用中 (${u.rate}%)`
                        : '0 台';
                }
                if (type !== ToiletType.SHARED_STALL && meta.waitPill) {
                    const wCount = queueCountMap[type] || 0;
                    meta.waitPill.textContent = `待ち ${wCount}人`;
                    meta.waitPill.classList.toggle('has-wait', wCount > 0);
                }
            });

            // 4. 待ち行列の更新
            this.renderQueue(ToiletType.MALE_URINAL, state.waitingAgents.maleUrinal);
            this.renderQueue(ToiletType.MALE_STALL, state.waitingAgents.maleStall);
            this.renderQueue(ToiletType.FEMALE_STALL, state.waitingAgents.femaleStall);

            // 5. KPIカード更新
            this.renderKPIs(state);

            // 6. 統計ダッシュボード更新（スロットリング）
            const now = performance.now();
            const countChanged = state.completedCount !== this.lastRenderedCompletedCount;
            if (forceStats || (countChanged && now - this.lastStatsRenderAt >= 120) || now - this.lastStatsRenderAt >= 500) {
                this.renderStats(state.completedWaits);
                this.renderDemographics(state.completedWaits);
                this.renderTimeSeries(state.completedWaits, state.time, state);
                this.lastRenderedCompletedCount = state.completedCount;
                this.lastStatsRenderAt = now;
            }
        }

        /**
         * 最適化モードの代表結果表示用（通常モード側のトイレDOMや待ち行列を上書きしない）
         * @param {Object} state
         */
        renderStatsOnly(state) {
            this.latestState = state;
            this.renderKPIs(state);
            this.renderStats(state.completedWaits);
            this.renderDemographics(state.completedWaits);
            this.renderTimeSeries(state.completedWaits, state.time, state);
            this.lastRenderedCompletedCount = state.completedCount;
            this.lastStatsRenderAt = performance.now();
        }

        renderKPIs(state) {
            const setTxt = (id, text) => {
                const el = document.getElementById(id);
                if (el) el.textContent = text;
            };

            const fmtDuration = (sec) => {
                if (!Number.isFinite(sec) || sec <= 0) return '0.0秒';
                if (sec >= 60) return `${(sec / 60).toFixed(1)}分`;
                return `${sec.toFixed(1)}秒`;
            };

            // 1. 現在待ち人数
            const totalWaiting = state.queues.total;
            setTxt('kpi-waiting-total', `${totalWaiting}人`);
            setTxt('kpi-waiting-sub', `男 ${state.queues.maleWaiting}人 / 女 ${state.queues.femaleWaiting}人`);

            const waitCard = document.getElementById('kpi-card-waiting');
            if (waitCard) {
                waitCard.classList.toggle('is-crowded', totalWaiting >= 10);
                waitCard.classList.toggle('is-warning', totalWaiting > 0 && totalWaiting < 10);
            }

            // 2. 平均・P95・即時利用率・最大待ち時間
            const waits = state.completedWaits;
            const utilRate = state.utilization ? state.utilization.rate : 0;
            const utilTotal = state.utilization ? state.utilization.total : 0;
            const utilOccupied = state.utilization ? state.utilization.occupied : 0;

            if (!waits || waits.length === 0) {
                setTxt('kpi-avg-wait', '0.0秒');
                setTxt('kpi-avg-wait-sub', '男 -- / 女 --');
                setTxt('kpi-p95-wait', '0.0秒');
                setTxt('kpi-max-wait-sub', '最大 --');
                setTxt('kpi-zero-wait-rate', '100.0%');
                setTxt('kpi-service-sub', `1分以内 -- / 完了 0人・稼働 ${utilRate}% (${utilOccupied}/${utilTotal})`);
            } else {
                let sumAll = 0;
                let sumMale = 0;
                let cntMale = 0;
                let sumFemale = 0;
                let cntFemale = 0;
                let zeroWaitCount = 0;
                let withinOneMinCount = 0;
                let maxWait = -1;
                let maxLabel = '';
                const allDurations = new Array(waits.length);

                for (let i = 0; i < waits.length; i++) {
                    const w = waits[i];
                    const d = w.duration;
                    allDurations[i] = d;
                    sumAll += d;
                    if (d < 1.0) zeroWaitCount++;
                    if (d <= 60.0) withinOneMinCount++;

                    if (w.gender === Gender.MALE) {
                        sumMale += d;
                        cntMale++;
                    } else {
                        sumFemale += d;
                        cntFemale++;
                    }
                    if (d > maxWait) {
                        maxWait = d;
                        const gTxt = w.gender === Gender.MALE ? '男性' : '女性';
                        const uTxt = w.usageType === 'LIGHT' ? '小' : '大';
                        maxLabel = `${gTxt}・${uTxt}`;
                    }
                }

                allDurations.sort((a, b) => a - b);
                const p95Idx = Math.max(0, Math.min(allDurations.length - 1, Math.ceil(allDurations.length * 0.95) - 1));
                const p95Wait = allDurations[p95Idx];

                const avgAll = sumAll / waits.length;
                const avgMaleStr = cntMale > 0 ? fmtDuration(sumMale / cntMale) : '--';
                const avgFemaleStr = cntFemale > 0 ? fmtDuration(sumFemale / cntFemale) : '--';
                const zeroWaitPct = ((zeroWaitCount / waits.length) * 100).toFixed(1);
                const withinOneMinPct = ((withinOneMinCount / waits.length) * 100).toFixed(1);

                setTxt('kpi-avg-wait', fmtDuration(avgAll));
                setTxt('kpi-avg-wait-sub', `男 ${avgMaleStr} / 女 ${avgFemaleStr}`);
                setTxt('kpi-p95-wait', fmtDuration(p95Wait));
                setTxt('kpi-max-wait-sub', maxLabel ? `最大 ${fmtDuration(maxWait)} (${maxLabel})` : '最大 --');
                setTxt('kpi-zero-wait-rate', `${zeroWaitPct}%`);
                setTxt('kpi-service-sub', `1分以内 ${withinOneMinPct}% / 完了 ${state.completedCount}人・稼働 ${utilRate}%`);
            }

            // 3. 設備不足による未利用通知
            const bannerEl = document.getElementById('facility-warning-banner');
            if (bannerEl) {
                let unservedEl = bannerEl.querySelector('.unserved-warning-item');
                if (state.unservedCount && state.unservedCount > 0) {
                    if (!unservedEl) {
                        unservedEl = document.createElement('div');
                        unservedEl.className = 'warning-item unserved-warning-item';
                        bannerEl.appendChild(unservedEl);
                    }
                    unservedEl.textContent = `※ 利用可能な設備がないため見送られた利用発生が ${state.unservedCount} 件あります。`;
                    bannerEl.hidden = false;
                } else if (unservedEl) {
                    unservedEl.remove();
                    if (bannerEl.children.length === 0) {
                        bannerEl.hidden = true;
                    }
                }
            }
        }

        renderQueue(type, agents) {
            const queueEl = this.queueElements[type];
            if (!queueEl) return;

            const MAX_ICONS = 60;
            const visibleCount = Math.min(agents.length, MAX_ICONS);
            let sig = `${agents.length}:`;
            for (let i = 0; i < visibleCount; i++) {
                const a = agents[i];
                sig += `${a.gender === Gender.MALE ? 'M' : 'F'}${a.usageType === 'LIGHT' ? 'L' : 'H'}`;
            }

            if (this.queueSignatures[type] === sig) return;
            this.queueSignatures[type] = sig;

            queueEl.innerHTML = '';
            if (agents.length === 0) {
                const placeholder = document.createElement('span');
                placeholder.className = 'queue-empty-hint';
                placeholder.textContent = '待機列なし';
                queueEl.appendChild(placeholder);
                return;
            }

            const fragment = document.createDocumentFragment();
            for (let i = 0; i < visibleCount; i++) {
                const agentInfo = agents[i];
                const d = document.createElement('div');
                const genderClass = agentInfo.gender === Gender.MALE ? 'male' : 'female';
                const usageClass = agentInfo.usageType === 'LIGHT' ? 'light' : 'heavy';
                d.className = `agent ${genderClass} ${usageClass}`;
                d.textContent = agentInfo.usageType === 'LIGHT' ? '小' : '大';
                fragment.appendChild(d);
            }

            if (agents.length > MAX_ICONS) {
                const more = document.createElement('span');
                more.className = 'queue-overflow-badge';
                more.textContent = `+${agents.length - MAX_ICONS}人`;
                fragment.appendChild(more);
            }

            queueEl.appendChild(fragment);
        }

        animateEntry(queueType, toiletId, gender, usageType) {
            if (this.currentSpeed > 150 || this.activeFlyers.size >= 10) return;

            const queueEl = this.queueElements[queueType];
            const toiletView = this.toiletElements.get(toiletId);
            if (!queueEl || !toiletView) return;

            const firstAgent = queueEl.querySelector('.agent');
            const startRect = firstAgent ? firstAgent.getBoundingClientRect() : queueEl.getBoundingClientRect();
            const toiletRect = toiletView.dom.getBoundingClientRect();
            if (toiletRect.width === 0 || toiletRect.height === 0) return;

            const startX = startRect.left;
            const startY = firstAgent ? startRect.top : startRect.top + 8;
            const endX = toiletRect.left + toiletRect.width / 2 - 12;
            const endY = toiletRect.top + toiletRect.height / 2 - 12;

            const genderClass = gender === Gender.MALE ? 'male' : 'female';
            const usageClass = usageType === 'LIGHT' ? 'light' : 'heavy';

            const flyer = document.createElement('div');
            flyer.className = `flying-agent ${genderClass} ${usageClass}`;
            flyer.textContent = usageType === 'LIGHT' ? '小' : '大';
            flyer.style.left = `${startX}px`;
            flyer.style.top = `${startY}px`;
            document.body.appendChild(flyer);
            this.activeFlyers.add(flyer);

            toiletView.agentInside.classList.add('hidden');
            toiletView.dom.classList.add('flying-agent-target-hidden');

            requestAnimationFrame(() => {
                flyer.style.transform = `translate(${endX - startX}px, ${endY - startY}px)`;
            });

            const timerId = setTimeout(() => {
                this.flyerTimers.delete(timerId);
                this.activeFlyers.delete(flyer);
                if (flyer.parentNode) flyer.parentNode.removeChild(flyer);
                toiletView.dom.classList.remove('flying-agent-target-hidden');
                if (toiletView.dom.classList.contains('occupied')) {
                    toiletView.agentInside.classList.remove('hidden');
                }
            }, 450);
            this.flyerTimers.add(timerId);
        }

        renderStats(waits) {
            const BUCKET_SIZE = 30;
            const MAX_BUCKETS = 16;

            const data = {
                'male-light': new Array(MAX_BUCKETS).fill(0),
                'male-heavy': new Array(MAX_BUCKETS).fill(0),
                'female-light': new Array(MAX_BUCKETS).fill(0),
                'female-heavy': new Array(MAX_BUCKETS).fill(0)
            };

            const rawDurations = {
                'male-light': [],
                'male-heavy': [],
                'female-light': [],
                'female-heavy': []
            };

            if (waits) {
                for (let i = 0; i < waits.length; i++) {
                    const w = waits[i];
                    const key = `${w.gender === Gender.MALE ? 'male' : 'female'}-${w.usageType === 'LIGHT' ? 'light' : 'heavy'}`;
                    if (data[key]) {
                        rawDurations[key].push(w.duration);
                        let bucketIdx = Math.floor(w.duration / BUCKET_SIZE);
                        if (bucketIdx >= MAX_BUCKETS) bucketIdx = MAX_BUCKETS - 1;
                        if (bucketIdx < 0) bucketIdx = 0;
                        data[key][bucketIdx]++;
                    }
                }
            }

            let sharedMaxScale = 5;
            if (this.histogramScaleMode === 'shared') {
                let globalMax = 0;
                CATEGORIES.forEach(cat => {
                    const m = Math.max(...data[cat.key], 0);
                    if (m > globalMax) globalMax = m;
                });
                sharedMaxScale = Math.max(5, Math.ceil(globalMax / 5) * 5);
            }

            const calcStats = (arr) => {
                if (arr.length === 0) return { avg: 0, med: 0, p95: 0, max: 0 };
                let sum = 0;
                let max = 0;
                for (let i = 0; i < arr.length; i++) {
                    sum += arr[i];
                    if (arr[i] > max) max = arr[i];
                }
                const avg = sum / arr.length;
                const sorted = arr.slice().sort((a, b) => a - b);
                const mid = Math.floor(sorted.length / 2);
                const med = sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
                const p95Idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1));
                const p95 = sorted[p95Idx];
                return { avg, med, p95, max };
            };

            const fmt = (v) => (v >= 60 ? `${(v / 60).toFixed(1)}分` : `${v.toFixed(1)}秒`);

            CATEGORIES.forEach(cat => {
                const key = cat.key;
                const container = document.getElementById(`hist-${key}`);
                if (!container) return;

                const counts = data[key];
                const localMaxCount = Math.max(...counts, 0);
                const scaleMax = this.histogramScaleMode === 'shared'
                    ? sharedMaxScale
                    : Math.max(5, Math.ceil(localMaxCount / 5) * 5);

                const scaleLabel = document.getElementById(`scale-${key}`);
                if (scaleLabel) {
                    scaleLabel.textContent = `縦軸: 人数 (最大 ${scaleMax}人)`;
                }

                const bars = container.querySelectorAll('.bar');
                counts.forEach((count, i) => {
                    const bar = bars[i];
                    if (bar) {
                        const height = (count / scaleMax) * 100;
                        bar.style.height = `${height}%`;
                        bar.dataset.count = String(count);
                    }
                });

                const statsEl = document.getElementById(`info-${key}`);
                if (statsEl) {
                    const { avg, med, p95, max } = calcStats(rawDurations[key]);
                    statsEl.innerHTML = `平均 <strong>${fmt(avg)}</strong> <span>(中央 ${fmt(med)} / P95 ${fmt(p95)} / 最大 ${fmt(max)} / ${rawDurations[key].length}件)</span>`;
                }
            });
        }

        renderDemographics(waits) {
            const counts = {
                'male-light': 0,
                'male-heavy': 0,
                'female-light': 0,
                'female-heavy': 0
            };
            let total = 0;

            if (waits) {
                for (let i = 0; i < waits.length; i++) {
                    const w = waits[i];
                    const key = `${w.gender === Gender.MALE ? 'male' : 'female'}-${w.usageType === 'LIGHT' ? 'light' : 'heavy'}`;
                    if (Object.prototype.hasOwnProperty.call(counts, key)) {
                        counts[key]++;
                        total++;
                    }
                }
            }

            const totalEl = document.getElementById('demo-total');
            if (totalEl) totalEl.textContent = String(total);

            const container = document.getElementById('demo-chart-bar');
            if (!container) return;

            if (container.children.length !== CATEGORIES.length) {
                container.innerHTML = '';
                CATEGORIES.forEach(cat => {
                    const seg = document.createElement('div');
                    seg.className = `demo-segment ${cat.key}`;
                    seg.id = `seg-${cat.key}`;
                    seg.style.width = '0%';
                    container.appendChild(seg);
                });
            }

            CATEGORIES.forEach(cat => {
                const seg = container.querySelector(`.${cat.key}`);
                const count = counts[cat.key];
                const pct = total > 0 ? (count / total) * 100 : 0;
                if (seg) {
                    seg.style.width = `${pct}%`;
                    seg.textContent = pct >= 7 ? `${count}人` : (pct >= 3.5 ? String(count) : '');
                    seg.title = `${cat.label}: ${count}人 (${pct.toFixed(1)}%)`;
                }
            });
        }

        renderTimeSeries(waits, currentTime, stateMeta) {
            if (!this.ctxTS || !this.timeSeriesCanvas) return;

            const meta = stateMeta || this.latestState;
            const canvas = this.timeSeriesCanvas;
            const ctx = this.ctxTS;
            const rect = canvas.getBoundingClientRect();
            const width = canvas.clientWidth || rect.width || 600;
            const height = canvas.clientHeight || rect.height || 220;
            if (width <= 0 || height <= 0) return;

            const dpi = window.devicePixelRatio || 1;
            if (canvas.width !== Math.round(width * dpi) || canvas.height !== Math.round(height * dpi)) {
                canvas.width = Math.round(width * dpi);
                canvas.height = Math.round(height * dpi);
            }

            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.scale(dpi, dpi);
            ctx.clearRect(0, 0, width, height);

            const styles = getComputedStyle(document.documentElement);
            const gridColor = styles.getPropertyValue('--border').trim() || '#e2e8f0';
            const axisColor = styles.getPropertyValue('--border-strong').trim() || '#cbd5e1';
            const textColor = styles.getPropertyValue('--text-muted').trim() || '#64748b';
            const accentDanger = styles.getPropertyValue('--danger').trim() || '#ef4444';
            const accentColor = styles.getPropertyValue('--accent').trim() || '#0f766e';
            const accentTextColor = styles.getPropertyValue('--accent-text').trim() || accentColor;
            const surfaceSubtle = styles.getPropertyValue('--surface-subtle').trim() || '#f8fafc';

            const colors = {
                'male-light': styles.getPropertyValue('--color-male-light').trim() || '#3b82f6',
                'male-heavy': styles.getPropertyValue('--color-male-heavy').trim() || '#1d4ed8',
                'female-light': styles.getPropertyValue('--color-female-light').trim() || '#ec4899',
                'female-heavy': styles.getPropertyValue('--color-female-heavy').trim() || '#be185d'
            };

            const padding = { top: 24, right: 16, bottom: 38, left: 48 };
            const graphW = width - padding.left - padding.right;
            const graphH = height - padding.top - padding.bottom;
            const maxX = Math.max(60, currentTime || 0);

            let maxY = 0.5;
            if (waits) {
                for (let i = 0; i < waits.length; i++) {
                    const key = `${waits[i].gender === Gender.MALE ? 'male' : 'female'}-${waits[i].usageType === 'LIGHT' ? 'light' : 'heavy'}`;
                    if (!this.visibleSeries[key]) continue;
                    const min = waits[i].duration / 60;
                    if (min > maxY) maxY = min;
                }
            }
            maxY = Math.ceil(maxY * 2) / 2;

            // Y軸グリッド・ラベル
            ctx.beginPath();
            ctx.strokeStyle = gridColor;
            ctx.lineWidth = 1;
            ctx.fillStyle = textColor;
            ctx.font = '10px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'right';

            const gridSteps = 5;
            for (let i = 0; i <= gridSteps; i++) {
                const y = padding.top + graphH - (i / gridSteps) * graphH;
                ctx.moveTo(padding.left, y);
                ctx.lineTo(width - padding.right, y);
                const val = maxY * (i / gridSteps);
                ctx.fillText(`${val.toFixed(1)}分`, padding.left - 6, y + 3);
            }
            ctx.stroke();

            // X軸目盛り
            const candidates = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 18000];
            const targetInterval = maxX / 5;
            let tickInterval = candidates[0];
            let bestDiff = Infinity;
            for (let i = 0; i < candidates.length; i++) {
                const diff = Math.abs(candidates[i] - targetInterval);
                if (diff < bestDiff) {
                    bestDiff = diff;
                    tickInterval = candidates[i];
                }
            }
            if (targetInterval > candidates[candidates.length - 1]) {
                tickInterval = Math.ceil(targetInterval / 600) * 600;
            }

            ctx.beginPath();
            ctx.strokeStyle = gridColor;
            ctx.textAlign = 'center';
            for (let t = tickInterval; t <= maxX; t += tickInterval) {
                const x = padding.left + (t / maxX) * graphW;
                ctx.moveTo(x, padding.top);
                ctx.lineTo(x, height - padding.bottom);

                const min = Math.floor(t / 60);
                const hrs = Math.floor(min / 60);
                const label = hrs > 0 ? `${hrs}:${String(min % 60).padStart(2, '0')}` : `${min}分`;
                if (x < width - padding.right + 4) {
                    ctx.fillText(label, x, height - padding.bottom + 14);
                }
            }
            ctx.stroke();

            // 主軸
            ctx.beginPath();
            ctx.strokeStyle = axisColor;
            ctx.moveTo(padding.left, padding.top);
            ctx.lineTo(padding.left, height - padding.bottom);
            ctx.lineTo(width - padding.right, height - padding.bottom);
            ctx.stroke();

            // 縦軸・横軸タイトルラベル
            ctx.save();
            ctx.fillStyle = textColor;
            ctx.font = 'bold 10px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText('↑ 待ち時間 (分)', padding.left, 12);
            ctx.textAlign = 'center';
            ctx.fillText('並び始めた時刻（経過時間） →', padding.left + graphW / 2, height - 5);
            ctx.restore();

            if (!waits || waits.length === 0) {
                ctx.fillStyle = textColor;
                ctx.font = '12px system-ui, -apple-system, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('シミュレーションを開始すると待ち時間の推移が表示されます', padding.left + graphW / 2, padding.top + graphH / 2);
                return;
            }

            // グループ化
            const groups = {
                'male-light': [],
                'male-heavy': [],
                'female-light': [],
                'female-heavy': []
            };
            for (let i = 0; i < waits.length; i++) {
                const w = waits[i];
                if (w.queueTime === undefined) continue;
                const key = `${w.gender === Gender.MALE ? 'male' : 'female'}-${w.usageType === 'LIGHT' ? 'light' : 'heavy'}`;
                if (groups[key] && this.visibleSeries[key]) {
                    groups[key].push({ x: w.queueTime, y: w.duration / 60 });
                }
            }

            const hasAnyVisibleSeries = Object.keys(this.visibleSeries).some(k => this.visibleSeries[k]);
            if (!hasAnyVisibleSeries) {
                ctx.fillStyle = textColor;
                ctx.font = '12px system-ui, -apple-system, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('表示する系列を凡例から選択してください', padding.left + graphW / 2, padding.top + graphH / 2);
                return;
            }

            const NUM_BINS = 60;
            const binSize = maxX / NUM_BINS;
            const isSmooth = this.timeSeriesMode === 'smooth';

            Object.keys(groups).forEach(key => {
                const points = groups[key];
                if (points.length === 0) return;

                // 薄い生データ散布点（最大400点にサンプリング）
                const step = Math.max(1, Math.floor(points.length / 400));
                ctx.save();
                ctx.fillStyle = colors[key];
                ctx.globalAlpha = isSmooth ? 0.16 : 0.30;
                for (let i = 0; i < points.length; i += step) {
                    const p = points[i];
                    const px = padding.left + (p.x / maxX) * graphW;
                    const py = padding.top + graphH - (p.y / maxY) * graphH;
                    ctx.beginPath();
                    ctx.arc(px, py, 2, 0, Math.PI * 2);
                    ctx.fill();
                }
                ctx.restore();

                // ビン集計
                const bins = new Array(NUM_BINS).fill(null).map(() => ({ sum: 0, count: 0 }));
                for (let i = 0; i < points.length; i++) {
                    let idx = Math.floor(points[i].x / binSize);
                    if (idx >= NUM_BINS) idx = NUM_BINS - 1;
                    if (idx < 0) idx = 0;
                    bins[idx].sum += points[i].y;
                    bins[idx].count++;
                }

                const pts = [];
                for (let b = 0; b < NUM_BINS; b++) {
                    if (bins[b].count === 0) continue;
                    let yVal;
                    if (isSmooth) {
                        let wSum = 0;
                        let wTotal = 0;
                        const kStart = Math.max(0, b - 2);
                        const kEnd = Math.min(NUM_BINS - 1, b + 2);
                        for (let k = kStart; k <= kEnd; k++) {
                            if (bins[k].count === 0) continue;
                            const weight = (3 - Math.abs(k - b)) * bins[k].count;
                            wSum += (bins[k].sum / bins[k].count) * weight;
                            wTotal += weight;
                        }
                        yVal = wTotal > 0 ? wSum / wTotal : (bins[b].sum / bins[b].count);
                    } else {
                        yVal = bins[b].sum / bins[b].count;
                    }
                    const centerX = (b + 0.5) * binSize;
                    pts.push({
                        x: padding.left + (centerX / maxX) * graphW,
                        y: padding.top + graphH - (yVal / maxY) * graphH
                    });
                }

                if (pts.length === 0) return;

                if (pts.length === 1) {
                    ctx.beginPath();
                    ctx.fillStyle = colors[key];
                    ctx.arc(pts[0].x, pts[0].y, 3, 0, Math.PI * 2);
                    ctx.fill();
                    return;
                }

                ctx.beginPath();
                ctx.strokeStyle = colors[key];
                ctx.lineWidth = 2.2;
                ctx.lineJoin = 'round';
                ctx.lineCap = 'round';

                if (!isSmooth || pts.length === 2) {
                    ctx.moveTo(pts[0].x, pts[0].y);
                    for (let i = 1; i < pts.length; i++) {
                        ctx.lineTo(pts[i].x, pts[i].y);
                    }
                } else {
                    ctx.moveTo(pts[0].x, pts[0].y);
                    for (let i = 1; i < pts.length - 1; i++) {
                        const midX = (pts[i].x + pts[i + 1].x) * 0.5;
                        const midY = (pts[i].y + pts[i + 1].y) * 0.5;
                        ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
                    }
                    const last = pts[pts.length - 1];
                    ctx.lineTo(last.x, last.y);
                }
                ctx.stroke();
            });

            // ラッシュ終了ガイド線（イベント・幕間ラッシュ時）
            if (meta && meta.arrivalPattern === 'burst' && Number(meta.burstDurationSeconds) > 0 && meta.burstDurationSeconds <= maxX) {
                const burstX = padding.left + (meta.burstDurationSeconds / maxX) * graphW;
                const burstMin = Math.round(meta.burstDurationSeconds / 60);
                const burstLabel = `ラッシュ終了 (${burstMin}分)`;

                ctx.save();
                ctx.beginPath();
                ctx.strokeStyle = accentColor;
                ctx.lineWidth = 1.4;
                ctx.setLineDash([5, 4]);
                ctx.moveTo(burstX, padding.top);
                ctx.lineTo(burstX, height - padding.bottom);
                ctx.stroke();
                ctx.setLineDash([]);

                ctx.font = 'bold 10px system-ui, -apple-system, sans-serif';
                const labelW = ctx.measureText(burstLabel).width;
                const placeLeft = burstX > width - padding.right - (labelW + 14);
                const labelX = placeLeft ? burstX - 5 : burstX + 5;
                const boxX = placeLeft ? (labelX - labelW - 3) : (labelX - 3);

                ctx.globalAlpha = 0.85;
                ctx.fillStyle = surfaceSubtle;
                ctx.fillRect(boxX, padding.top + 1, labelW + 6, 14);
                ctx.globalAlpha = 1;

                ctx.fillStyle = accentTextColor;
                ctx.textAlign = placeLeft ? 'right' : 'left';
                ctx.fillText(burstLabel, labelX, padding.top + 11);
                ctx.restore();
            }

            // 現在時刻インジケーター
            if (currentTime > 0) {
                const currX = padding.left + (currentTime / maxX) * graphW;
                ctx.save();
                ctx.beginPath();
                ctx.strokeStyle = accentDanger;
                ctx.lineWidth = 1.2;
                ctx.setLineDash([4, 3]);
                ctx.moveTo(currX, padding.top);
                ctx.lineTo(currX, height - padding.bottom);
                ctx.stroke();
                ctx.restore();
            }
        }
    }

    ns.Visualizer = Visualizer;
})(window.ToiletSim = window.ToiletSim || {});
