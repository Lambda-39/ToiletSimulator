(function (ns) {
    'use strict';

    const { DefaultConfig, FrequencyPresets, BurstShapePresets, ScenarioPresets, UrlParamMap, OptimizerDefaults, DistributionUtils, SimulationEngine } = ns;

    class ConfigPanel {
        constructor(engine, callbacks) {
            this.engine = engine;
            this.onStart = callbacks.onStart;
            this.onStop = callbacks.onStop;
            this.onReset = callbacks.onReset;
            this.onConfigChange = callbacks.onConfigChange;
            this.onOptimizerSettingChange = callbacks.onOptimizerSettingChange || null;

            this.config = Object.assign({}, DefaultConfig);
            this.optConfig = Object.assign({}, OptimizerDefaults);
            this.activeScenarioId = 'office';
            this.isRunning = false;
            this.isCompleted = false;
            this.elapsedTime = 0;
            this.optimizerBusy = false;
            this.currentMode = 'simulate';

            this.applyFromQueryParams();
            this.bindEvents();
            this.syncAllInputsToConfig();
            this.updateDisplayValues();
            this.updateScenarioButtons();
            this.updateSpeedChips();
            this.updateFacilityWarnings();
            this.drawDistribution();
            this.drawBurstWave();
            this.setupResizeObserver();
        }

        /**
         * URLクエリパラメータから設定を読み込み
         */
        applyFromQueryParams() {
            if (typeof window === 'undefined' || !window.location || !window.location.search) return;
            const params = new URLSearchParams(window.location.search);
            let hasAnyParam = false;

            UrlParamMap.forEach(({ param, key, min, max, integer }) => {
                if (!params.has(param)) return;
                const rawStr = params.get(param);
                if (rawStr === null || rawStr.trim() === '') return;
                const raw = Number(rawStr);
                if (!Number.isFinite(raw)) return;
                let clamped = Math.min(max, Math.max(min, raw));
                if (integer) clamped = Math.round(clamped);
                else clamped = Math.round(clamped * 10) / 10;
                this.config[key] = clamped;
                hasAnyParam = true;
            });

            if (params.has('ap')) {
                const ap = params.get('ap');
                if (ap === 'steady' || ap === 'burst') {
                    this.config.arrivalPattern = ap;
                    hasAnyParam = true;
                }
            }
            if (params.has('bs')) {
                const bs = params.get('bs');
                if (BurstShapePresets[bs]) {
                    this.config.burstShape = bs;
                    hasAnyParam = true;
                }
            }

            if (hasAnyParam) {
                this.activeScenarioId = this.detectMatchingScenario();
            }
        }

        /**
         * 現在の設定を表す共有URLを生成
         * @returns {string}
         */
        buildShareUrl() {
            const url = new URL(window.location.href);
            const params = new URLSearchParams();

            if (this.config.arrivalPattern !== DefaultConfig.arrivalPattern) {
                params.set('ap', this.config.arrivalPattern);
            }
            if (this.config.burstShape !== DefaultConfig.burstShape) {
                params.set('bs', this.config.burstShape);
            }

            UrlParamMap.forEach(({ param, key, integer }) => {
                const val = this.config[key];
                const defVal = DefaultConfig[key];
                if (val !== defVal) {
                    params.set(param, integer ? String(Math.round(val)) : String(Number(val).toFixed(1)));
                }
            });

            const query = params.toString();
            url.search = query ? `?${query}` : '';
            return url.toString();
        }

        detectMatchingScenario() {
            const commonKeys = [
                'maleUrinals', 'maleStalls', 'sharedStalls', 'femaleStalls',
                'totalAgents', 'genderRatio', 'arrivalPattern',
                'frequencyMultiplier', 'visitsLightPerDay', 'visitsHeavyPerDay',
                'durationMaleLight', 'durationMaleHeavy', 'durationFemaleLight', 'durationFemaleHeavy',
                'intervalUrinal', 'intervalStall'
            ];
            const burstKeys = ['burstDurationMinutes', 'burstShape'];

            const entries = Object.values(ScenarioPresets);
            for (let i = 0; i < entries.length; i++) {
                const preset = entries[i];
                const fullPreset = Object.assign({}, DefaultConfig, preset.config);
                const keysToCheck = fullPreset.arrivalPattern === 'burst'
                    ? commonKeys.concat(burstKeys)
                    : commonKeys;

                const match = keysToCheck.every(k => {
                    const cur = this.config[k];
                    const target = fullPreset[k];
                    if (typeof target === 'string') return cur === target;
                    return Math.abs(Number(cur) - Number(target)) < 0.01;
                });

                if (match) return preset.id;
            }
            return null;
        }

        setupResizeObserver() {
            if (typeof ResizeObserver === 'undefined') return;
            const distBox = document.querySelector('.distribution-box');
            const burstBox = document.querySelector('.burst-chart-box');
            const ro = new ResizeObserver((entries) => {
                for (let i = 0; i < entries.length; i++) {
                    if (entries[i].target === distBox) this.drawDistribution();
                    else if (entries[i].target === burstBox) this.drawBurstWave();
                }
            });
            if (distBox) ro.observe(distBox);
            if (burstBox) ro.observe(burstBox);
        }

        bindEvents() {
            const getEl = (id) => document.getElementById(id);

            this.inputs = {
                maleUrinals: getEl('inp-male-urinals'),
                maleStalls: getEl('inp-male-stalls'),
                sharedStalls: getEl('inp-shared-stalls'),
                femaleStalls: getEl('inp-female-stalls'),
                totalAgents: getEl('inp-total-agents'),
                genderRatio: getEl('inp-gender-ratio'),
                frequencyMultiplier: getEl('inp-frequency-multiplier'),
                visitsLightPerDay: getEl('inp-visits-light'),
                visitsHeavyPerDay: getEl('inp-visits-heavy'),
                durationMaleLight: getEl('inp-duration-male-light'),
                durationMaleHeavy: getEl('inp-duration-male-heavy'),
                durationFemaleLight: getEl('inp-duration-female-light'),
                durationFemaleHeavy: getEl('inp-duration-female-heavy'),
                intervalUrinal: getEl('inp-interval-urinal'),
                intervalStall: getEl('inp-interval-stall'),
                speed: getEl('inp-speed')
            };

            this.sliders = {
                maleUrinals: getEl('slider-male-urinals'),
                maleStalls: getEl('slider-male-stalls'),
                sharedStalls: getEl('slider-shared-stalls'),
                femaleStalls: getEl('slider-female-stalls'),
                totalAgents: getEl('slider-total-agents'),
                frequencyMultiplier: getEl('slider-frequency-multiplier')
            };

            this.presetSelect = getEl('sel-frequency-preset');
            this.populateFrequencyPresets();
            this.bindScenarioPresets();
            this.bindFrequencyControls();
            this.bindArrivalPatternControls();
            this.bindStandardInputs();
            this.bindSpeedControls();
            this.bindActionButtons();
            this.bindOptimizerControls();
        }

        populateFrequencyPresets() {
            if (!this.presetSelect) return;
            this.presetSelect.innerHTML = '';

            const customOpt = document.createElement('option');
            customOpt.value = 'CUSTOM';
            customOpt.textContent = 'カスタム設定';
            this.presetSelect.appendChild(customOpt);

            Object.values(FrequencyPresets).forEach(data => {
                const opt = document.createElement('option');
                opt.value = String(data.value);
                opt.textContent = `${data.label} (x${data.value.toFixed(1)})`;
                this.presetSelect.appendChild(opt);
            });
        }

        bindScenarioPresets() {
            const toggleBtn = document.getElementById('btn-toggle-scenarios');
            const cardEl = document.getElementById('card-scenario-presets');
            const bodyEl = document.getElementById('scenario-body');
            if (toggleBtn && cardEl && bodyEl) {
                toggleBtn.addEventListener('click', () => {
                    const collapsed = !bodyEl.hidden;
                    bodyEl.hidden = collapsed;
                    cardEl.classList.toggle('is-collapsed', collapsed);
                    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
                    toggleBtn.textContent = collapsed ? '開く' : '閉じる';
                });
            }

            const container = document.getElementById('scenario-presets');
            if (!container) return;

            container.innerHTML = '';
            const groups = [
                { category: 'steady', label: '定常（日常・商業・交通）' },
                { category: 'burst', label: 'イベント・ラッシュ（幕間・開演前）' }
            ];

            const allScenarios = Object.values(ScenarioPresets);
            groups.forEach(g => {
                const groupEl = document.createElement('div');
                groupEl.className = 'scenario-group';

                const labelEl = document.createElement('div');
                labelEl.className = 'scenario-group-label';
                labelEl.textContent = g.label;
                groupEl.appendChild(labelEl);

                const gridEl = document.createElement('div');
                gridEl.className = 'scenario-grid';

                allScenarios
                    .filter(s => s.category === g.category)
                    .forEach(scenario => {
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.className = 'scenario-chip';
                        btn.dataset.scenario = scenario.id;
                        btn.title = scenario.description;
                        btn.textContent = scenario.label;

                        btn.addEventListener('click', () => {
                            if (this.isLocked()) return;
                            const keepSpeed = this.config.speed;
                            this.config = Object.assign({}, DefaultConfig, scenario.config, { speed: keepSpeed });
                            this.activeScenarioId = scenario.id;
                            this.syncAllInputsToConfig();
                            this.updateDisplayValues();
                            this.updateScenarioButtons();
                            this.updateFacilityWarnings();
                            this.updateOptimizerConditionSummary();
                            this.drawDistribution();
                            this.drawBurstWave();
                            if (this.onConfigChange) this.onConfigChange(this.config);
                            if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
                        });

                        gridEl.appendChild(btn);
                    });

                groupEl.appendChild(gridEl);
                container.appendChild(groupEl);
            });
        }

        updateScenarioButtons() {
            const buttons = document.querySelectorAll('#scenario-presets .scenario-chip');
            buttons.forEach(btn => {
                const isActive = btn.dataset.scenario === this.activeScenarioId;
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
            });

            const descEl = document.getElementById('scenario-description');
            const active = this.activeScenarioId ? ScenarioPresets[this.activeScenarioId] : null;
            if (descEl) {
                descEl.textContent = active ? active.description : 'カスタム設定（手動調整中）';
            }
            const badgeEl = document.getElementById('scenario-active-badge');
            if (badgeEl) {
                badgeEl.textContent = active ? active.label : 'カスタム';
            }
        }

        bindFrequencyControls() {
            const freqInput = this.inputs.frequencyMultiplier;
            const freqSlider = this.sliders.frequencyMultiplier;
            const presetSelect = this.presetSelect;

            if (presetSelect && freqInput) {
                presetSelect.addEventListener('change', (e) => {
                    if (e.target.value === 'CUSTOM') return;
                    const val = Number(e.target.value);
                    this.config.frequencyMultiplier = val;
                    freqInput.value = val.toFixed(1);
                    if (freqSlider) {
                        freqSlider.value = String(val);
                        this.updateSliderBackground(freqSlider);
                    }
                    this.onManualConfigUpdate();
                });
            }

            if (freqInput) {
                freqInput.addEventListener('input', (e) => {
                    if (e.target.value.trim() === '') return;
                    let val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    if (val < 0.5) val = 0.5;
                    if (val > 10.0) val = 10.0;
                    this.config.frequencyMultiplier = val;
                    if (freqSlider) {
                        freqSlider.value = String(val);
                        this.updateSliderBackground(freqSlider);
                    }
                    this.syncFrequencyPresetSelect(val);
                    this.onManualConfigUpdate();
                });

                freqInput.addEventListener('change', (e) => {
                    const rawStr = e.target.value.trim();
                    let val = rawStr === '' ? DefaultConfig.frequencyMultiplier : Number(rawStr);
                    if (!Number.isFinite(val) || val < 0.5) val = 0.5;
                    if (val > 10.0) val = 10.0;
                    val = Math.round(val * 10) / 10;
                    e.target.value = val.toFixed(1);
                    this.config.frequencyMultiplier = val;
                    if (freqSlider) {
                        freqSlider.value = String(val);
                        this.updateSliderBackground(freqSlider);
                    }
                    this.syncFrequencyPresetSelect(val);
                    this.onManualConfigUpdate();
                });
            }

            if (freqSlider && freqInput) {
                freqSlider.addEventListener('input', (e) => {
                    const val = Number(e.target.value);
                    this.config.frequencyMultiplier = val;
                    freqInput.value = val.toFixed(1);
                    this.updateSliderBackground(freqSlider);
                    this.syncFrequencyPresetSelect(val);
                    this.onManualConfigUpdate();
                });
            }
        }

        syncFrequencyPresetSelect(val) {
            if (!this.presetSelect) return;
            const matched = Object.values(FrequencyPresets).find(p => Math.abs(p.value - val) < 0.01);
            this.presetSelect.value = matched ? String(matched.value) : 'CUSTOM';
        }

        bindStandardInputs() {
            const sliderBackedKeys = [
                'maleUrinals',
                'maleStalls',
                'sharedStalls',
                'femaleStalls',
                'totalAgents'
            ];

            const floatKeys = ['visitsLightPerDay', 'visitsHeavyPerDay'];

            Object.keys(this.inputs).forEach(key => {
                if (key === 'frequencyMultiplier' || key === 'speed') return;
                const input = this.inputs[key];
                if (!input) return;

                const slider = this.sliders[key] || null;
                const minVal = input.min !== '' ? Number(input.min) : 0;
                const maxVal = input.max !== '' ? Number(input.max) : Infinity;
                const isInt = !floatKeys.includes(key);

                if (slider) {
                    slider.addEventListener('input', (e) => {
                        const val = Number(e.target.value);
                        this.config[key] = val;
                        input.value = String(val);
                        this.updateSliderBackground(slider);
                        this.onManualConfigUpdate();
                    });
                }

                input.addEventListener('input', (e) => {
                    if (e.target.value.trim() === '') return;
                    let val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    val = Math.min(maxVal, Math.max(minVal, val));
                    if (isInt) val = Math.round(val);
                    this.config[key] = val;

                    if (slider) {
                        const sMax = Number(slider.max) || 20;
                        slider.value = String(Math.min(val, sMax));
                        this.updateSliderBackground(slider);
                    }
                    this.onManualConfigUpdate();
                });

                input.addEventListener('change', (e) => {
                    const rawStr = e.target.value.trim();
                    let val = rawStr === '' ? DefaultConfig[key] : Number(rawStr);
                    if (!Number.isFinite(val) || val < minVal) val = minVal;
                    if (val > maxVal) val = maxVal;
                    val = isInt ? Math.round(val) : (Math.round(val * 10) / 10);
                    e.target.value = String(val);
                    this.config[key] = val;
                    if (slider && sliderBackedKeys.includes(key)) {
                        const sMax = Number(slider.max) || 20;
                        slider.value = String(Math.min(val, sMax));
                        this.updateSliderBackground(slider);
                    }
                    this.onManualConfigUpdate();
                });
            });
        }

        bindSpeedControls() {
            const speedInput = this.inputs.speed;
            if (speedInput) {
                speedInput.addEventListener('input', (e) => {
                    const val = Number(e.target.value);
                    this.config.speed = val;
                    this.updateSpeedDisplay();
                    this.updateSpeedChips();
                });
            }

            const chips = document.querySelectorAll('#speed-presets .speed-chip');
            chips.forEach(chip => {
                chip.addEventListener('click', () => {
                    const val = Number(chip.dataset.speed);
                    if (!Number.isFinite(val)) return;
                    this.config.speed = val;
                    if (speedInput) {
                        speedInput.value = String(val);
                    }
                    this.updateSpeedDisplay();
                    this.updateSpeedChips();
                });
            });
        }

        bindActionButtons() {
            this.startBtn = document.getElementById('btn-start');
            this.resetBtn = document.getElementById('btn-reset');

            if (this.startBtn) {
                this.startBtn.addEventListener('click', () => {
                    if (this.isRunning) {
                        this.isRunning = false;
                        this.onStop();
                        this.updateButtonState();
                    } else {
                        if (this.isCompleted) {
                            this.isCompleted = false;
                            this.elapsedTime = 0;
                            this.onReset();
                        }
                        this.isRunning = true;
                        this.onStart(this.config);
                        this.updateButtonState();
                        this.setInputsLocked(true);
                    }
                });
            }

            if (this.resetBtn) {
                this.resetBtn.addEventListener('click', () => {
                    this.isRunning = false;
                    this.isCompleted = false;
                    this.elapsedTime = 0;
                    this.onReset();
                    this.updateButtonState();
                    this.setInputsLocked(false);
                });
            }

            this.updateButtonState();
            this.setInputsLocked(false);
        }

        onManualConfigUpdate() {
            this.activeScenarioId = this.detectMatchingScenario();
            this.updateScenarioButtons();
            this.updateDisplayValues();
            this.updateFacilityWarnings();
            this.updateOptimizerConditionSummary();
            this.drawDistribution();
            this.drawBurstWave();
            if (this.onConfigChange) this.onConfigChange(this.config);
            if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
        }

        setMode(mode) {
            this.currentMode = mode === 'optimize' ? 'optimize' : 'simulate';
            this.updateFacilityWarnings();
        }

        syncAllInputsToConfig() {
            Object.keys(this.inputs).forEach(key => {
                const el = this.inputs[key];
                if (!el) return;
                if (key === 'frequencyMultiplier') {
                    el.value = Number(this.config[key]).toFixed(1);
                } else {
                    el.value = String(this.config[key]);
                }
            });

            Object.keys(this.sliders).forEach(key => {
                const slider = this.sliders[key];
                if (!slider) return;
                const sMax = Number(slider.max) || 20;
                const val = Number(this.config[key]);
                slider.value = String(Math.min(sMax, val));
                this.updateSliderBackground(slider);
            });

            this.syncFrequencyPresetSelect(this.config.frequencyMultiplier);
            this.syncArrivalPatternUI();
            this.syncOptSharedStalls();
            this.updateSpeedDisplay();
            this.updateSpeedChips();
            this.updateOptimizerConditionSummary();
        }

        isLocked() {
            return this.isRunning || this.elapsedTime > 0;
        }

        setInputsLocked(locked) {
            if (this.presetSelect) this.presetSelect.disabled = locked;

            Object.keys(this.inputs).forEach(key => {
                if (key === 'speed') return;
                const el = this.inputs[key];
                if (el) el.disabled = locked;
            });

            Object.keys(this.sliders).forEach(key => {
                const el = this.sliders[key];
                if (el) el.disabled = locked;
            });

            const scenarioButtons = document.querySelectorAll('#scenario-presets .scenario-chip');
            scenarioButtons.forEach(btn => {
                btn.disabled = locked;
            });

            document.querySelectorAll('#arrival-pattern-switcher .pattern-tab').forEach(btn => {
                btn.disabled = locked;
            });
            document.querySelectorAll('#burst-duration-presets .burst-chip').forEach(btn => {
                btn.disabled = locked;
            });
            if (this.burstControls) {
                Object.values(this.burstControls).forEach(el => {
                    if (el) el.disabled = locked;
                });
            }

            const lockNotice = document.getElementById('config-lock-notice');
            if (lockNotice) {
                lockNotice.hidden = !locked;
                if (locked) {
                    lockNotice.textContent = this.optimizerBusy
                        ? '最適化探索の実行中のため、設定はロックされています。変更するには完了を待つか「中止」を押してください。'
                        : '実行中または一時停止中のため、設備・利用者設定はロックされています。変更するには「リセット」を押してください。';
                }
            }
        }

        updateButtonState() {
            const badge = document.getElementById('sim-status-badge');

            if (this.startBtn) {
                if (this.isRunning) {
                    this.startBtn.classList.add('is-running');
                    this.startBtn.textContent = '一時停止';
                } else if (this.isCompleted) {
                    this.startBtn.classList.remove('is-running');
                    this.startBtn.textContent = '最初から再実行';
                } else {
                    this.startBtn.classList.remove('is-running');
                    this.startBtn.textContent = this.elapsedTime > 0 ? '再開' : 'スタート';
                }
            }

            if (badge) {
                badge.classList.remove('is-running', 'is-paused', 'is-done');
                if (this.isRunning) {
                    badge.classList.add('is-running');
                    badge.textContent = '実行中';
                } else if (this.isCompleted) {
                    badge.classList.add('is-done');
                    badge.textContent = 'ラッシュ完了';
                } else if (this.elapsedTime > 0) {
                    badge.classList.add('is-paused');
                    badge.textContent = '一時停止';
                } else {
                    badge.textContent = '待機中';
                }
            }
        }

        updateSpeedDisplay() {
            const speedCtx = document.getElementById('val-speed');
            if (speedCtx) speedCtx.textContent = String(this.config.speed);
            if (this.inputs.speed) this.updateSliderBackground(this.inputs.speed);
        }

        updateSpeedChips() {
            const chips = document.querySelectorAll('#speed-presets .speed-chip');
            chips.forEach(chip => {
                const val = Number(chip.dataset.speed);
                const active = val === Number(this.config.speed);
                chip.classList.toggle('active', active);
                chip.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        }

        updateDisplayValues() {
            const totalAgents = Math.max(0, Math.floor(Number(this.config.totalAgents) || 0));
            const ratio = Math.min(100, Math.max(0, Number(this.config.genderRatio) || 0));
            const maleCount = Math.floor(totalAgents * (ratio / 100));
            const femaleCount = totalAgents - maleCount;

            const setTxt = (id, val) => {
                const el = document.getElementById(id);
                if (el) el.textContent = String(val);
            };

            setTxt('val-male-ratio', ratio);
            setTxt('val-female-ratio', 100 - ratio);
            setTxt('val-male-count', maleCount);
            setTxt('val-female-count', femaleCount);

            const totalFixtures =
                (Number(this.config.maleUrinals) || 0) +
                (Number(this.config.maleStalls) || 0) +
                (Number(this.config.sharedStalls) || 0) +
                (Number(this.config.femaleStalls) || 0);
            setTxt('total-fixtures-badge', `合計 ${totalFixtures}器具`);

            const ratioInput = this.inputs.genderRatio;
            if (ratioInput) {
                ratioInput.style.background = `linear-gradient(to right, var(--gender-male) 0%, var(--gender-male) ${ratio}%, var(--gender-female) ${ratio}%, var(--gender-female) 100%)`;
            }

            this.updateSpeedDisplay();
            this.updateUsageStats(maleCount, femaleCount);
        }

        updateUsageStats(maleCount, femaleCount) {
            const setTxt = (id, val) => {
                const el = document.getElementById(id);
                if (el) el.textContent = String(val);
            };

            const titleEl = document.getElementById('estimated-stats-title');

            if (this.config.arrivalPattern === 'burst') {
                const d = SimulationEngine.computeBurstDemand(this.config);
                const pctTxt = (d.perAgentRate * 100).toFixed(1);

                if (titleEl) {
                    titleEl.textContent = `ラッシュ総発生数 (${d.burstMin}分間・計${d.totalBurstUsers}人 / 換算${pctTxt}%)`;
                }

                setTxt('stat-male-light', Math.round(d.burstMale * d.lightProb));
                setTxt('stat-male-heavy', Math.round(d.burstMale * d.heavyProb));
                setTxt('stat-female-light', Math.round(d.burstFemale * d.lightProb));
                setTxt('stat-female-heavy', Math.round(d.burstFemale * d.heavyProb));
                return;
            }

            if (titleEl) {
                titleEl.textContent = '推定利用回数 (1時間あたり)';
            }

            const frequencyMultiplier = Number(this.config.frequencyMultiplier) || 1.0;
            const visitsLight = Number(this.config.visitsLightPerDay) || 0;
            const visitsHeavy = Number(this.config.visitsHeavyPerDay) || 0;

            const effectiveLight = visitsLight * frequencyMultiplier;
            const effectiveHeavy = visitsHeavy * frequencyMultiplier;
            const totalEffectiveVisits = effectiveLight + effectiveHeavy;

            const visitsPerAgentPerHour = totalEffectiveVisits / DefaultConfig.ACTIVE_HOURS;
            const heavyRatio = totalEffectiveVisits > 0 ? (effectiveHeavy / totalEffectiveVisits) : 0;
            const lightRatio = 1.0 - heavyRatio;

            const calcStats = (count) => {
                const totalPerHour = count * visitsPerAgentPerHour;
                return {
                    light: Math.round(totalPerHour * lightRatio),
                    heavy: Math.round(totalPerHour * heavyRatio)
                };
            };

            const mStats = calcStats(maleCount);
            const fStats = calcStats(femaleCount);

            setTxt('stat-male-light', mStats.light);
            setTxt('stat-male-heavy', mStats.heavy);
            setTxt('stat-female-light', fStats.light);
            setTxt('stat-female-heavy', fStats.heavy);
        }

        bindArrivalPatternControls() {
            const getEl = (id) => document.getElementById(id);

            this.burstControls = {
                durationInput: getEl('inp-burst-duration'),
                durationSlider: getEl('slider-burst-duration'),
                shapeSelect: getEl('sel-burst-shape')
            };

            document.querySelectorAll('#arrival-pattern-switcher .pattern-tab').forEach(btn => {
                btn.addEventListener('click', () => {
                    if (this.isLocked()) return;
                    const pattern = btn.dataset.pattern;
                    if (pattern !== 'steady' && pattern !== 'burst') return;
                    this.config.arrivalPattern = pattern;
                    this.syncArrivalPatternUI();
                    this.onManualConfigUpdate();
                });
            });

            const { durationInput, durationSlider, shapeSelect } = this.burstControls;

            if (shapeSelect) {
                shapeSelect.innerHTML = '';
                Object.entries(BurstShapePresets).forEach(([key, def]) => {
                    const opt = document.createElement('option');
                    opt.value = key;
                    opt.textContent = def.label;
                    shapeSelect.appendChild(opt);
                });
                shapeSelect.addEventListener('change', (e) => {
                    this.config.burstShape = e.target.value;
                    this.onManualConfigUpdate();
                });
            }

            const setDuration = (val) => {
                const clamped = Math.max(5, Math.min(120, Math.round(val)));
                this.config.burstDurationMinutes = clamped;
                if (durationInput) durationInput.value = String(clamped);
                if (durationSlider) {
                    durationSlider.value = String(clamped);
                    this.updateSliderBackground(durationSlider);
                }
                this.updateBurstChips();
                this.onManualConfigUpdate();
            };

            if (durationInput) {
                durationInput.addEventListener('input', (e) => {
                    if (e.target.value.trim() === '') return;
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v)) return;
                    const clamped = Math.max(5, Math.min(120, Math.round(v)));
                    this.config.burstDurationMinutes = clamped;
                    if (durationSlider) {
                        durationSlider.value = String(clamped);
                        this.updateSliderBackground(durationSlider);
                    }
                    this.updateBurstChips();
                    this.onManualConfigUpdate();
                });
                durationInput.addEventListener('change', (e) => {
                    const rawStr = e.target.value.trim();
                    const v = rawStr === '' ? DefaultConfig.burstDurationMinutes : Number(rawStr);
                    setDuration(Number.isFinite(v) ? v : DefaultConfig.burstDurationMinutes);
                });
            }
            if (durationSlider) {
                durationSlider.addEventListener('input', (e) => setDuration(Number(e.target.value)));
            }
            document.querySelectorAll('#burst-duration-presets .burst-chip').forEach(chip => {
                chip.addEventListener('click', () => {
                    if (this.isLocked() || this.optimizerBusy) return;
                    const v = Number(chip.dataset.minutes);
                    if (Number.isFinite(v)) setDuration(v);
                });
            });

            this.syncArrivalPatternUI();
        }

        updateBurstChips() {
            document.querySelectorAll('#burst-duration-presets .burst-chip').forEach(chip => {
                const active = Number(chip.dataset.minutes) === Number(this.config.burstDurationMinutes);
                chip.classList.toggle('active', active);
                chip.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        }

        syncArrivalPatternUI() {
            const isBurst = this.config.arrivalPattern === 'burst';

            const hintEl = document.getElementById('arrival-model-hint');
            if (hintEl) {
                hintEl.textContent = isBurst ? 'イベント集中波形' : 'ポアソン到着 (16h)';
            }

            document.querySelectorAll('#arrival-pattern-switcher .pattern-tab').forEach(btn => {
                const active = btn.dataset.pattern === (isBurst ? 'burst' : 'steady');
                btn.classList.toggle('active', active);
                btn.setAttribute('aria-selected', active ? 'true' : 'false');
            });

            const steadyFields = document.getElementById('arrival-steady-fields');
            const burstFields = document.getElementById('arrival-burst-fields');
            if (steadyFields) steadyFields.hidden = isBurst;
            if (burstFields) burstFields.hidden = !isBurst;

            if (this.burstControls) {
                const { durationInput, durationSlider, shapeSelect } = this.burstControls;
                if (durationInput) durationInput.value = String(this.config.burstDurationMinutes);
                if (durationSlider) {
                    durationSlider.value = String(this.config.burstDurationMinutes);
                    this.updateSliderBackground(durationSlider);
                }
                if (shapeSelect) shapeSelect.value = this.config.burstShape || 'early';
            }
            this.updateBurstChips();
            if (isBurst) {
                this.drawBurstWave();
            }
        }

        updateFacilityWarnings() {
            const warnings = SimulationEngine.getFacilityWarnings(this.config, {
                isOptimizerMode: this.currentMode === 'optimize'
            });
            const panelEl = document.getElementById('facility-warning-panel');
            const bannerEl = document.getElementById('facility-warning-banner');

            [panelEl, bannerEl].forEach(el => {
                if (!el) return;
                if (warnings.length === 0) {
                    el.hidden = true;
                    el.innerHTML = '';
                } else {
                    el.hidden = false;
                    el.innerHTML = warnings.map(w => `<div class="warning-item">${w}</div>`).join('');
                }
            });
        }

        updateSliderBackground(slider) {
            if (!slider) return;
            const min = Number(slider.min) || 0;
            const max = Number(slider.max) || 100;
            const val = Number(slider.value);
            const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
            slider.style.background = `linear-gradient(to right, var(--accent) 0%, var(--accent) ${pct}%, var(--slider-track) ${pct}%, var(--slider-track) 100%)`;
        }

        updateTime(timeSeconds, totalWaiting) {
            this.elapsedTime = timeSeconds;
            const h = Math.floor(timeSeconds / 3600).toString().padStart(2, '0');
            const m = Math.floor((timeSeconds % 3600) / 60).toString().padStart(2, '0');
            const s = Math.floor(timeSeconds % 60).toString().padStart(2, '0');

            const tEl = document.getElementById('stat-time');
            if (tEl) tEl.textContent = `${h}:${m}:${s}`;

            if (totalWaiting !== undefined) {
                const wEl = document.getElementById('ctrl-waiting-mini');
                if (wEl) wEl.textContent = `${totalWaiting}人`;
            }
        }

        bindOptimizerControls() {
            const getEl = (id) => document.getElementById(id);

            this.optControls = {
                sharedInput: getEl('inp-opt-shared-stalls'),
                sharedSlider: getEl('slider-opt-shared-stalls'),
                maxWaitInput: getEl('inp-opt-max-wait'),
                maxWaitSlider: getEl('slider-opt-max-wait'),
                metricSelect: getEl('sel-opt-metric'),
                precisionSelect: getEl('sel-opt-precision'),
                maxFixturesInput: getEl('inp-opt-max-fixtures')
            };

            const { sharedInput, sharedSlider, maxWaitInput, maxWaitSlider, metricSelect, precisionSelect, maxFixturesInput } = this.optControls;

            const setSharedStalls = (val) => {
                const clamped = Math.max(0, Math.min(50, Math.floor(val)));
                this.config.sharedStalls = clamped;
                if (this.inputs.sharedStalls) this.inputs.sharedStalls.value = String(clamped);
                if (this.sliders.sharedStalls) {
                    this.sliders.sharedStalls.value = String(Math.min(20, clamped));
                    this.updateSliderBackground(this.sliders.sharedStalls);
                }
                if (sharedInput) sharedInput.value = String(clamped);
                if (sharedSlider) {
                    sharedSlider.value = String(Math.min(20, clamped));
                    this.updateSliderBackground(sharedSlider);
                }
                this.onManualConfigUpdate();
            };

            if (sharedInput) {
                sharedInput.addEventListener('input', (e) => {
                    if (e.target.value.trim() === '') return;
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v)) return;
                    const clamped = Math.max(0, Math.min(50, Math.floor(v)));
                    this.config.sharedStalls = clamped;
                    if (this.inputs.sharedStalls) this.inputs.sharedStalls.value = String(clamped);
                    if (this.sliders.sharedStalls) {
                        this.sliders.sharedStalls.value = String(Math.min(20, clamped));
                        this.updateSliderBackground(this.sliders.sharedStalls);
                    }
                    if (sharedSlider) {
                        sharedSlider.value = String(Math.min(20, clamped));
                        this.updateSliderBackground(sharedSlider);
                    }
                    this.onManualConfigUpdate();
                });
                sharedInput.addEventListener('change', (e) => {
                    const rawStr = e.target.value.trim();
                    const v = rawStr === '' ? DefaultConfig.sharedStalls : Number(rawStr);
                    setSharedStalls(Number.isFinite(v) ? v : DefaultConfig.sharedStalls);
                });
            }
            if (sharedSlider) {
                sharedSlider.addEventListener('input', (e) => {
                    setSharedStalls(Number(e.target.value));
                });
            }

            const setMaxWait = (val) => {
                const clamped = Math.max(10, Math.min(600, Math.round(val)));
                this.optConfig.maxWaitSeconds = clamped;
                if (maxWaitInput) maxWaitInput.value = String(clamped);
                if (maxWaitSlider) {
                    maxWaitSlider.value = String(Math.min(300, clamped));
                    this.updateSliderBackground(maxWaitSlider);
                }
                this.updateWaitChips();
                this.updateOptimizerConditionSummary();
                if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
            };

            if (maxWaitInput) {
                maxWaitInput.addEventListener('input', (e) => {
                    if (e.target.value.trim() === '') return;
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) {
                        this.optConfig.maxWaitSeconds = Math.max(10, Math.min(600, Math.round(v)));
                        if (maxWaitSlider) {
                            maxWaitSlider.value = String(Math.min(300, Math.max(10, this.optConfig.maxWaitSeconds)));
                            this.updateSliderBackground(maxWaitSlider);
                        }
                        this.updateWaitChips();
                        this.updateOptimizerConditionSummary();
                        if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
                    }
                });
                maxWaitInput.addEventListener('change', (e) => {
                    const rawStr = e.target.value.trim();
                    const v = rawStr === '' ? OptimizerDefaults.maxWaitSeconds : Number(rawStr);
                    setMaxWait(Number.isFinite(v) ? v : OptimizerDefaults.maxWaitSeconds);
                });
            }

            if (maxWaitSlider) {
                maxWaitSlider.addEventListener('input', (e) => {
                    setMaxWait(Number(e.target.value));
                });
                this.updateSliderBackground(maxWaitSlider);
            }

            document.querySelectorAll('#opt-wait-presets .wait-chip').forEach(chip => {
                chip.addEventListener('click', () => {
                    if (this.optimizerBusy) return;
                    const v = Number(chip.dataset.wait);
                    if (Number.isFinite(v)) setMaxWait(v);
                });
            });

            if (metricSelect) {
                metricSelect.addEventListener('change', (e) => {
                    this.optConfig.metric = e.target.value;
                    this.updateOptimizerConditionSummary();
                    if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
                });
            }

            if (precisionSelect) {
                precisionSelect.addEventListener('change', (e) => {
                    this.optConfig.precision = e.target.value;
                    if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
                });
            }

            if (maxFixturesInput) {
                maxFixturesInput.addEventListener('change', (e) => {
                    const rawStr = e.target.value.trim();
                    let v = rawStr === '' ? OptimizerDefaults.maxFixturesPerType : Number(rawStr);
                    if (!Number.isFinite(v) || v < 5) v = 5;
                    if (v > 100) v = 100;
                    v = Math.floor(v);
                    e.target.value = String(v);
                    this.optConfig.maxFixturesPerType = v;
                    if (this.onOptimizerSettingChange) this.onOptimizerSettingChange();
                });
            }

            this.syncOptSharedStalls();
            this.updateWaitChips();
            this.updateOptimizerConditionSummary();
        }

        syncOptSharedStalls() {
            if (!this.optControls) return;
            const val = Math.max(0, Math.floor(Number(this.config.sharedStalls) || 0));
            if (this.optControls.sharedInput) this.optControls.sharedInput.value = String(val);
            if (this.optControls.sharedSlider) {
                this.optControls.sharedSlider.value = String(Math.min(20, val));
                this.updateSliderBackground(this.optControls.sharedSlider);
            }
        }

        updateWaitChips() {
            document.querySelectorAll('#opt-wait-presets .wait-chip').forEach(chip => {
                const active = Number(chip.dataset.wait) === Number(this.optConfig.maxWaitSeconds);
                chip.classList.toggle('active', active);
                chip.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        }

        updateOptimizerConditionSummary() {
            const summaryEl = document.getElementById('opt-condition-summary');
            if (!summaryEl) return;
            const metricLabels = {
                p95: 'P95',
                avg: '平均',
                max: '最大'
            };
            const mLabel = metricLabels[this.optConfig.metric] || 'P95';
            summaryEl.textContent = `共用個室: ${this.config.sharedStalls}個固定 / 目標: ${mLabel} ${this.optConfig.maxWaitSeconds}秒以内`;
        }

        applyOptimizedCounts(counts) {
            this.config.maleUrinals = Math.max(0, Math.floor(counts.maleUrinals || 0));
            this.config.maleStalls = Math.max(0, Math.floor(counts.maleStalls || 0));
            this.config.sharedStalls = Math.max(0, Math.floor(counts.sharedStalls || 0));
            this.config.femaleStalls = Math.max(0, Math.floor(counts.femaleStalls || 0));

            this.activeScenarioId = this.detectMatchingScenario();
            this.syncAllInputsToConfig();
            this.updateScenarioButtons();
            this.updateDisplayValues();
            this.updateFacilityWarnings();
            this.updateOptimizerConditionSummary();
        }

        setOptimizerBusy(busy) {
            this.optimizerBusy = !!busy;
            this.setInputsLocked(busy || this.isLocked());

            if (this.optControls) {
                Object.values(this.optControls).forEach(el => {
                    if (el) el.disabled = !!busy;
                });
            }
            document.querySelectorAll('#opt-wait-presets .wait-chip').forEach(chip => {
                chip.disabled = !!busy;
            });
        }

        drawDistribution() {
            const canvas = document.getElementById('distribution-canvas');
            if (!canvas) return;

            const dpr = window.devicePixelRatio || 1;
            const rect = canvas.getBoundingClientRect();
            const logicalWidth = canvas.clientWidth || rect.width || 300;
            const logicalHeight = canvas.clientHeight || rect.height || 130;
            if (logicalWidth <= 0 || logicalHeight <= 0) return;

            if (canvas.width !== Math.round(logicalWidth * dpr) || canvas.height !== Math.round(logicalHeight * dpr)) {
                canvas.width = Math.round(logicalWidth * dpr);
                canvas.height = Math.round(logicalHeight * dpr);
            }

            const ctx = canvas.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.scale(dpr, dpr);

            const styles = getComputedStyle(document.documentElement);
            const axisColor = styles.getPropertyValue('--border-strong').trim() || '#cbd5e1';
            const gridColor = styles.getPropertyValue('--border').trim() || '#e2e8f0';
            const textColor = styles.getPropertyValue('--text-muted').trim() || '#64748b';
            const cML = styles.getPropertyValue('--color-male-light').trim() || '#3b82f6';
            const cMH = styles.getPropertyValue('--color-male-heavy').trim() || '#1d4ed8';
            const cFL = styles.getPropertyValue('--color-female-light').trim() || '#ec4899';
            const cFH = styles.getPropertyValue('--color-female-heavy').trim() || '#be185d';

            const width = logicalWidth;
            const height = logicalHeight;
            ctx.clearRect(0, 0, width, height);

            const margin = { top: 8, right: 12, bottom: 20, left: 16 };
            const chartW = width - margin.left - margin.right;
            const chartH = height - margin.top - margin.bottom;
            const chartBottom = margin.top + chartH;
            const maxX = 480;

            const maxDur = DefaultConfig.MAX_USAGE_DURATION;
            const series = [
                {
                    params: DistributionUtils.solveTruncatedLogNormalParams(this.config.durationMaleLight, DefaultConfig.CV_LIGHT, maxDur),
                    color: cML
                },
                {
                    params: DistributionUtils.solveTruncatedLogNormalParams(this.config.durationMaleHeavy, DefaultConfig.CV_HEAVY, maxDur),
                    color: cMH
                },
                {
                    params: DistributionUtils.solveTruncatedLogNormalParams(this.config.durationFemaleLight, DefaultConfig.CV_LIGHT, maxDur),
                    color: cFL
                },
                {
                    params: DistributionUtils.solveTruncatedLogNormalParams(this.config.durationFemaleHeavy, DefaultConfig.CV_HEAVY, maxDur),
                    color: cFH
                }
            ];

            const calcMaxY = (p) => {
                const sigma2 = p.sigma * p.sigma;
                const mode = Math.min(p.maxVal, Math.exp(p.mu - sigma2));
                return DistributionUtils.truncatedLogNormalPdf(mode, p);
            };

            const globalMaxY = Math.max(...series.map(s => calcMaxY(s.params)), 1e-6);

            // 縦グリッド
            ctx.beginPath();
            ctx.strokeStyle = gridColor;
            ctx.lineWidth = 1;
            for (let t = 60; t <= maxX; t += 60) {
                const px = margin.left + (t / maxX) * chartW;
                ctx.moveTo(px, margin.top);
                ctx.lineTo(px, chartBottom);
            }
            ctx.stroke();

            // 曲線描画（薄い塗り＋線）
            series.forEach(s => {
                ctx.beginPath();
                ctx.moveTo(margin.left, chartBottom);
                for (let px = margin.left; px <= margin.left + chartW; px += 1.5) {
                    const x = ((px - margin.left) / chartW) * maxX;
                    const p = DistributionUtils.truncatedLogNormalPdf(x, s.params);
                    const py = chartBottom - (p / globalMaxY) * (chartH * 0.9);
                    ctx.lineTo(px, py);
                }
                ctx.lineTo(margin.left + chartW, chartBottom);
                ctx.closePath();
                ctx.save();
                ctx.globalAlpha = 0.08;
                ctx.fillStyle = s.color;
                ctx.fill();
                ctx.restore();

                ctx.beginPath();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = 2;
                let started = false;
                for (let px = margin.left; px <= margin.left + chartW; px += 1.5) {
                    const x = ((px - margin.left) / chartW) * maxX;
                    const p = DistributionUtils.truncatedLogNormalPdf(x, s.params);
                    const py = chartBottom - (p / globalMaxY) * (chartH * 0.9);
                    if (!started) {
                        ctx.moveTo(px, py);
                        started = true;
                    } else {
                        ctx.lineTo(px, py);
                    }
                }
                ctx.stroke();
            });

            // 軸線
            ctx.beginPath();
            ctx.strokeStyle = axisColor;
            ctx.lineWidth = 1;
            ctx.moveTo(margin.left, margin.top);
            ctx.lineTo(margin.left, chartBottom);
            ctx.lineTo(margin.left + chartW, chartBottom);
            ctx.stroke();

            // X軸ラベル
            ctx.fillStyle = textColor;
            ctx.font = '10px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'center';
            for (let t = 0; t <= maxX; t += 120) {
                const px = margin.left + (t / maxX) * chartW;
                const label = t === 0 ? '0' : `${t / 60}分`;
                ctx.fillText(label, px, height - 4);
            }
        }

        drawBurstWave() {
            const canvas = document.getElementById('burst-wave-canvas');
            const summaryEl = document.getElementById('burst-peak-summary');

            const demand = SimulationEngine.computeBurstDemand(this.config);
            const burstMin = demand.burstMin;
            const totalBurst = demand.totalBurstUsers;
            const shapeDef = BurstShapePresets[this.config.burstShape] || BurstShapePresets.early;
            const alpha = shapeDef.alpha;
            const beta = shapeDef.beta;

            const isUniform = alpha === 1 && beta === 1;
            const uMode = isUniform ? 0.5 : (alpha - 1) / (alpha + beta - 2);
            const avgRate = totalBurst / burstMin;
            const peakRate = avgRate * DistributionUtils.betaPdf(uMode, alpha, beta);

            if (summaryEl) {
                summaryEl.textContent = isUniform
                    ? `Beta(1, 1) / 一定 ${peakRate.toFixed(1)}人/分`
                    : `Beta(${alpha}, ${beta}) / ピーク ${peakRate.toFixed(1)}人/分`;
            }

            if (!canvas) return;
            const parent = canvas.parentElement;
            const rawWidth = parent ? parent.clientWidth : (canvas.clientWidth || canvas.getBoundingClientRect().width);
            if (rawWidth <= 0 || canvas.clientHeight <= 0) return;
            const logicalWidth = Math.min(1200, Math.round(rawWidth));
            const logicalHeight = 108;

            const dpr = window.devicePixelRatio || 1;
            const targetW = Math.round(logicalWidth * dpr);
            const targetH = Math.round(logicalHeight * dpr);
            canvas.style.width = '100%';
            canvas.style.height = `${logicalHeight}px`;
            if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
            }

            const ctx = canvas.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.scale(dpr, dpr);

            const styles = getComputedStyle(document.documentElement);
            const gridColor = styles.getPropertyValue('--border').trim() || '#dce4ee';
            const axisColor = styles.getPropertyValue('--border-strong').trim() || '#b8c6d6';
            const textColor = styles.getPropertyValue('--text-muted').trim() || '#475569';
            const accentColor = styles.getPropertyValue('--accent').trim() || '#0f766e';
            const accentTextColor = styles.getPropertyValue('--accent-text').trim() || accentColor;

            const width = logicalWidth;
            const height = logicalHeight;
            ctx.clearRect(0, 0, width, height);

            const margin = { top: 14, right: 12, bottom: 20, left: 32 };
            const chartW = width - margin.left - margin.right;
            const chartH = height - margin.top - margin.bottom;
            const chartBottom = margin.top + chartH;

            let maxY = 1;
            if (peakRate > 0) {
                const target = peakRate * 1.25;
                const mag = Math.pow(10, Math.floor(Math.log10(target)));
                const norm = target / mag;
                const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
                maxY = nice * mag;
            }

            // 横グリッド・Y軸ラベル
            ctx.beginPath();
            ctx.strokeStyle = gridColor;
            ctx.lineWidth = 1;
            ctx.fillStyle = textColor;
            ctx.font = '10px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'right';
            for (let i = 0; i <= 2; i++) {
                const py = chartBottom - (i / 2) * chartH;
                ctx.moveTo(margin.left, py);
                ctx.lineTo(margin.left + chartW, py);
                const val = maxY * (i / 2);
                const label = val >= 10 ? String(Math.round(val)) : val.toFixed(1).replace(/\.0$/, '');
                ctx.fillText(label, margin.left - 4, py + 3);
            }
            ctx.stroke();

            // 縦グリッド
            ctx.beginPath();
            ctx.strokeStyle = gridColor;
            for (let i = 1; i <= 4; i++) {
                const px = margin.left + (i / 4) * chartW;
                ctx.moveTo(px, margin.top);
                ctx.lineTo(px, chartBottom);
            }
            ctx.stroke();

            // 曲線（塗り + 線）
            const steps = 120;
            ctx.beginPath();
            ctx.moveTo(margin.left, chartBottom);
            for (let i = 0; i <= steps; i++) {
                const u = i / steps;
                const rate = avgRate * DistributionUtils.betaPdf(u, alpha, beta);
                const px = margin.left + u * chartW;
                const py = chartBottom - Math.min(1, rate / maxY) * chartH;
                ctx.lineTo(px, py);
            }
            ctx.lineTo(margin.left + chartW, chartBottom);
            ctx.closePath();
            ctx.save();
            ctx.globalAlpha = 0.14;
            ctx.fillStyle = accentColor;
            ctx.fill();
            ctx.restore();

            ctx.beginPath();
            ctx.strokeStyle = accentColor;
            ctx.lineWidth = 2.2;
            ctx.lineJoin = 'round';
            for (let i = 0; i <= steps; i++) {
                const u = i / steps;
                const rate = avgRate * DistributionUtils.betaPdf(u, alpha, beta);
                const px = margin.left + u * chartW;
                const py = chartBottom - Math.min(1, rate / maxY) * chartH;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.stroke();

            // 軸線
            ctx.beginPath();
            ctx.strokeStyle = axisColor;
            ctx.lineWidth = 1;
            ctx.moveTo(margin.left, margin.top);
            ctx.lineTo(margin.left, chartBottom);
            ctx.lineTo(margin.left + chartW, chartBottom);
            ctx.stroke();

            // X軸ラベル
            ctx.fillStyle = textColor;
            ctx.font = '10px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText('0分', margin.left, height - 4);
            ctx.textAlign = 'center';
            const halfLabel = Number.isInteger(burstMin / 2) ? `${burstMin / 2}分` : `${(burstMin / 2).toFixed(1)}分`;
            ctx.fillText(halfLabel, margin.left + chartW * 0.5, height - 4);
            ctx.textAlign = 'right';
            ctx.fillText(`${burstMin}分`, margin.left + chartW, height - 4);

            if (totalBurst <= 0) {
                ctx.fillStyle = textColor;
                ctx.textAlign = 'center';
                ctx.fillText('発生 0人', margin.left + chartW * 0.5, margin.top + chartH * 0.5);
                return;
            }

            // ピークマーカー・注釈
            if (!isUniform) {
                const peakX = margin.left + uMode * chartW;
                const peakY = chartBottom - Math.min(1, peakRate / maxY) * chartH;
                const peakMin = uMode * burstMin;
                const peakMinLabel = Number.isInteger(peakMin) ? `${peakMin}分` : `${peakMin.toFixed(1)}分`;

                ctx.save();
                ctx.beginPath();
                ctx.strokeStyle = accentColor;
                ctx.lineWidth = 1;
                ctx.setLineDash([3, 3]);
                ctx.moveTo(peakX, peakY);
                ctx.lineTo(peakX, chartBottom);
                ctx.stroke();
                ctx.restore();

                ctx.beginPath();
                ctx.fillStyle = accentColor;
                ctx.arc(peakX, peakY, 3.2, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = accentTextColor;
                ctx.font = 'bold 10px system-ui, -apple-system, sans-serif';
                if (uMode < 0.22) {
                    ctx.textAlign = 'left';
                    ctx.fillText(`ピーク ${peakMinLabel}`, peakX + 5, Math.max(10, peakY - 4));
                } else if (uMode > 0.78) {
                    ctx.textAlign = 'right';
                    ctx.fillText(`ピーク ${peakMinLabel}`, peakX - 5, Math.max(10, peakY - 4));
                } else {
                    ctx.textAlign = 'center';
                    ctx.fillText(`ピーク ${peakMinLabel}`, peakX, Math.max(10, peakY - 5));
                }
            }
        }
    }

    ns.ConfigPanel = ConfigPanel;
})(window.ToiletSim = window.ToiletSim || {});
