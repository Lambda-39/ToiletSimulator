(function (ns) {
    'use strict';

    const { Gender, SimulationEngine, OptimizerDefaults, OptimizerPrecisionPresets } = ns;

    const GROUP_KEYS = ['male-light', 'male-heavy', 'female-light', 'female-heavy'];

    /**
     * Mulberry32 シード付き疑似乱数生成器
     * @param {number} seed
     * @returns {function(): number}
     */
    function createSeededRng(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0;
            a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function computeMetricValue(durations, metric) {
        if (!durations || durations.length === 0) return null;
        if (metric === 'avg') {
            let sum = 0;
            for (let i = 0; i < durations.length; i++) sum += durations[i];
            return sum / durations.length;
        }
        if (metric === 'max') {
            let maxVal = 0;
            for (let i = 0; i < durations.length; i++) {
                if (durations[i] > maxVal) maxVal = durations[i];
            }
            return maxVal;
        }
        // 'p95'
        const sorted = durations.slice().sort((a, b) => a - b);
        const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1));
        return sorted[idx];
    }

    function yieldToUi() {
        return new Promise(resolve => setTimeout(resolve, 0));
    }

    class FixtureOptimizer {
        /**
         * 指定された器具数構成を複数試行で評価（メモ化あり）
         */
        static evaluateCandidate(baseConfig, counts, options, cache) {
            const u = Math.max(0, Math.floor(counts.maleUrinals || 0));
            const m = Math.max(0, Math.floor(counts.maleStalls || 0));
            const s = Math.max(0, Math.floor(counts.sharedStalls || 0));
            const f = Math.max(0, Math.floor(counts.femaleStalls || 0));

            const key = `${u}_${m}_${s}_${f}`;
            if (cache && cache.has(key)) {
                return cache.get(key);
            }

            const trialConfig = Object.assign({}, baseConfig, {
                maleUrinals: u,
                maleStalls: m,
                sharedStalls: s,
                femaleStalls: f
            });

            const trials = Math.max(1, options.trials || 3);
            const isBurst = baseConfig.arrivalPattern === 'burst';
            const durationSeconds = isBurst
                ? (Math.max(1, Number(baseConfig.burstDurationMinutes) || 20) * 60 + 3600)
                : Math.max(60, options.durationSeconds || 14400);
            const metric = options.metric || 'p95';
            const maxWaitSeconds = Math.max(1, options.maxWaitSeconds || 60);

            const metricSums = {
                'male-light': 0,
                'male-heavy': 0,
                'female-light': 0,
                'female-heavy': 0
            };
            const metricCounts = {
                'male-light': 0,
                'male-heavy': 0,
                'female-light': 0,
                'female-heavy': 0
            };

            let totalZeroWait = 0;
            let totalSamples = 0;
            let unservedTotal = 0;
            const engine = new SimulationEngine();

            for (let t = 0; t < trials; t++) {
                const rng = createSeededRng(104729 + t * 7919);
                engine.init(trialConfig, rng);
                const { state, effectiveWaits } = engine.runFastSimulation(durationSeconds);
                unservedTotal += (state.unservedCount || 0);

                const grouped = {
                    'male-light': [],
                    'male-heavy': [],
                    'female-light': [],
                    'female-heavy': []
                };

                for (let i = 0; i < effectiveWaits.length; i++) {
                    const w = effectiveWaits[i];
                    totalSamples++;
                    if (w.duration < 1.0) totalZeroWait++;
                    const gKey = `${w.gender === Gender.MALE ? 'male' : 'female'}-${w.usageType === 'LIGHT' ? 'light' : 'heavy'}`;
                    if (grouped[gKey]) grouped[gKey].push(w.duration);
                }

                for (let k = 0; k < GROUP_KEYS.length; k++) {
                    const gKey = GROUP_KEYS[k];
                    const val = computeMetricValue(grouped[gKey], metric);
                    if (val !== null) {
                        metricSums[gKey] += val;
                        metricCounts[gKey]++;
                    }
                }
            }

            const groupMetrics = {};
            let worstMetric = 0;
            let hasAnyMetric = false;

            for (let k = 0; k < GROUP_KEYS.length; k++) {
                const gKey = GROUP_KEYS[k];
                if (metricCounts[gKey] > 0) {
                    const avgVal = metricSums[gKey] / metricCounts[gKey];
                    groupMetrics[gKey] = avgVal;
                    if (avgVal > worstMetric) worstMetric = avgVal;
                    hasAnyMetric = true;
                } else {
                    groupMetrics[gKey] = null;
                }
            }

            const zeroWaitRate = totalSamples > 0 ? (totalZeroWait / totalSamples) * 100 : 100;
            const totalFixtures = u + m + s + f;
            const passed = (unservedTotal === 0) && (!hasAnyMetric || worstMetric <= maxWaitSeconds);

            const result = {
                counts: {
                    maleUrinals: u,
                    maleStalls: m,
                    sharedStalls: s,
                    femaleStalls: f
                },
                totalFixtures,
                groupMetrics,
                worstMetric,
                zeroWaitRate,
                unservedTotal,
                passed
            };

            if (cache) cache.set(key, result);
            return result;
        }

        /**
         * 共用個室数固定で、待ち時間上限を満たす最小器具数およびパレート代替候補を探索
         */
        static async optimize(baseConfig, optOptions, callbacks) {
            const cb = callbacks || {};
            const onProgress = typeof cb.onProgress === 'function' ? cb.onProgress : () => {};
            const shouldCancel = typeof cb.shouldCancel === 'function' ? cb.shouldCancel : () => false;

            const precisionDef = OptimizerPrecisionPresets[optOptions.precision] || OptimizerPrecisionPresets.standard;
            const options = {
                sharedStalls: Math.max(0, Math.floor(Number(optOptions.sharedStalls) || 0)),
                maxWaitSeconds: Math.max(10, Number(optOptions.maxWaitSeconds) || OptimizerDefaults.maxWaitSeconds),
                metric: optOptions.metric || OptimizerDefaults.metric,
                durationSeconds: precisionDef.durationSeconds,
                trials: precisionDef.trials,
                maxFixturesPerType: Math.max(5, Math.min(100, Math.floor(Number(optOptions.maxFixturesPerType) || OptimizerDefaults.maxFixturesPerType)))
            };

            const cache = new Map();
            let evalCount = 0;
            const maxF = options.maxFixturesPerType;
            const s = options.sharedStalls;

            const runEval = async (u, m, f, phaseLabel) => {
                if (shouldCancel()) throw new Error('OPTIMIZER_CANCELLED');
                const res = FixtureOptimizer.evaluateCandidate(
                    baseConfig,
                    { maleUrinals: u, maleStalls: m, sharedStalls: s, femaleStalls: f },
                    options,
                    cache
                );
                evalCount++;
                onProgress({
                    evalCount,
                    phase: phaseLabel,
                    percent: Math.min(95, 10 + Math.round((evalCount / 35) * 85)),
                    current: res
                });
                await yieldToUi();
                return res;
            };

            const totalAgents = Math.max(0, Math.floor(Number(baseConfig.totalAgents) || 0));
            const isBurst = baseConfig.arrivalPattern === 'burst';
            const visitsLight = Math.max(0, Number(baseConfig.visitsLightPerDay) || 0);
            const visitsHeavy = Math.max(0, Number(baseConfig.visitsHeavyPerDay) || 0);
            const genderRatio = Math.min(100, Math.max(0, Number(baseConfig.genderRatio) || 0));

            const baseMaleCount = Math.floor(totalAgents * (genderRatio / 100));
            const baseFemaleCount = totalAgents - baseMaleCount;
            const burstDemand = isBurst ? SimulationEngine.computeBurstDemand(baseConfig) : null;
            const maleCount = isBurst ? burstDemand.burstMale : baseMaleCount;
            const femaleCount = isBurst ? burstDemand.burstFemale : baseFemaleCount;

            const hasLight = visitsLight > 0;
            const hasHeavy = visitsHeavy > 0;
            const noArrivals = (maleCount + femaleCount) === 0 || (!hasLight && !hasHeavy);
            if (noArrivals) {
                const zeroRes = await runEval(0, 0, 0, '条件確認完了');
                const repState = FixtureOptimizer.buildRepresentativeState(baseConfig, zeroRes.counts, options);
                return {
                    achieved: true,
                    best: zeroRes,
                    candidates: [zeroRes],
                    representativeState: repState,
                    evalCount,
                    options
                };
            }

            const hasMale = maleCount > 0;
            const hasFemale = femaleCount > 0;

            // 理論トラフィック強度による安全な探索下限ヒント
            const rawIntU = Number(baseConfig.intervalUrinal);
            const intU = Math.max(0, Number.isFinite(rawIntU) ? rawIntU : 5);
            const rawIntS = Number(baseConfig.intervalStall);
            const intS = Math.max(0, Number.isFinite(rawIntS) ? rawIntS : 10);

            const durML = Math.max(1, Number(baseConfig.durationMaleLight) || 30) + intU;
            const durMH = Math.max(1, Number(baseConfig.durationMaleHeavy) || 300) + intS;
            const durFL = Math.max(1, Number(baseConfig.durationFemaleLight) || 90) + intS;
            const durFH = Math.max(1, Number(baseConfig.durationFemaleHeavy) || 300) + intS;

            let rhoML = 0;
            let rhoMH = 0;
            let rhoF = 0;
            let safetyFactor = 0.85;

            if (isBurst) {
                const burstSec = burstDemand.burstMin * 60;
                const hProb = burstDemand.heavyProb;
                const lProb = burstDemand.lightProb;
                rhoML = ((maleCount * lProb) / burstSec) * durML;
                rhoMH = ((maleCount * hProb) / burstSec) * durMH;
                rhoF = (femaleCount / burstSec) * (lProb * durFL + hProb * durFH);
                safetyFactor = 0.5;
            } else {
                const freq = Math.max(0.1, Number(baseConfig.frequencyMultiplier) || 1.0);
                const activeSec = 16 * 3600;
                rhoML = ((maleCount * visitsLight * freq) / activeSec) * durML;
                rhoMH = ((maleCount * visitsHeavy * freq) / activeSec) * durMH;
                rhoF = ((femaleCount * freq) / activeSec) * (visitsLight * durFL + visitsHeavy * durFH);
                safetyFactor = 0.85;
            }

            const binarySearchMin = async (lowInit, highInit, evalFn, checkFn) => {
                let lo = lowInit;
                let hi = highInit;
                let bestRes = null;
                while (lo <= hi) {
                    const mid = Math.floor((lo + hi) / 2);
                    const res = await evalFn(mid);
                    if (checkFn(res)) {
                        bestRes = res;
                        hi = mid - 1;
                    } else {
                        lo = mid + 1;
                    }
                }
                return bestRes;
            };

            // 1. 男子小便器の最小数 uMin を二分探索
            let uMin = 0;
            if (hasMale && hasLight) {
                const mTemp = hasHeavy ? maxF : 0;
                const fTemp = hasFemale ? maxF : 0;
                const uStart = Math.max(1, Math.min(maxF, Math.floor(rhoML * safetyFactor)));
                const uRes = await binarySearchMin(
                    uStart,
                    maxF,
                    (u) => runEval(u, mTemp, fTemp, `男子小便器を探索中 (試行: ${u}台)`),
                    (res) => {
                        const val = res.groupMetrics['male-light'];
                        return val === null || val <= options.maxWaitSeconds;
                    }
                );
                uMin = uRes ? uRes.counts.maleUrinals : maxF;
            }

            // 2. 男子個室 mLow / 女子個室 fLow の下限を二分探索
            let mLow = 0;
            if (hasMale && hasHeavy) {
                const fTemp = hasFemale ? maxF : 0;
                const mFloorHint = Math.max(0, Math.floor(rhoMH * safetyFactor) - s);
                const mStart = Math.min(maxF, Math.max(s > 0 ? 0 : 1, mFloorHint));
                const mRes = await binarySearchMin(
                    mStart,
                    maxF,
                    (m) => runEval(uMin, m, fTemp, `男子個室の下限を探索中 (試行: ${m}台)`),
                    (res) => {
                        const val = res.groupMetrics['male-heavy'];
                        return (res.unservedTotal === 0) && (val === null || val <= options.maxWaitSeconds);
                    }
                );
                mLow = mRes ? mRes.counts.maleStalls : maxF;
            }

            let fLow = 0;
            if (hasFemale) {
                const mTemp = (hasMale && hasHeavy) ? maxF : 0;
                const fFloorHint = Math.max(0, Math.floor(rhoF * safetyFactor) - s);
                const fStart = Math.min(maxF, Math.max(s > 0 ? 0 : 1, fFloorHint));
                const fRes = await binarySearchMin(
                    fStart,
                    maxF,
                    (f) => runEval(uMin, mTemp, f, `女子個室の下限を探索中 (試行: ${f}台)`),
                    (res) => {
                        const fl = res.groupMetrics['female-light'];
                        const fh = res.groupMetrics['female-heavy'];
                        const okL = fl === null || fl <= options.maxWaitSeconds;
                        const okH = fh === null || fh <= options.maxWaitSeconds;
                        return (res.unservedTotal === 0) && okL && okH;
                    }
                );
                fLow = fRes ? fRes.counts.femaleStalls : maxF;
            }

            const feasibleList = [];

            if (s === 0 || !hasMale || !hasFemale || !hasHeavy) {
                let uCur = uMin;
                let mCur = mLow;
                let fCur = fLow;
                let res = await runEval(uCur, mCur, fCur, '最適バランスを検証中');
                if (res.passed) {
                    feasibleList.push(res);
                } else {
                    for (let step = 0; step < 5 && !res.passed; step++) {
                        let changed = false;
                        const ml = res.groupMetrics['male-light'];
                        const mh = res.groupMetrics['male-heavy'];
                        const fl = res.groupMetrics['female-light'];
                        const fh = res.groupMetrics['female-heavy'];

                        if (ml !== null && ml > options.maxWaitSeconds && uCur < maxF) {
                            uCur++;
                            changed = true;
                        }
                        if (mh !== null && mh > options.maxWaitSeconds && mCur < maxF) {
                            mCur++;
                            changed = true;
                        }
                        if (((fl !== null && fl > options.maxWaitSeconds) || (fh !== null && fh > options.maxWaitSeconds)) && fCur < maxF) {
                            fCur++;
                            changed = true;
                        }
                        if (!changed) break;
                        res = await runEval(uCur, mCur, fCur, '境界条件を微調整中');
                        if (res.passed) {
                            feasibleList.push(res);
                            break;
                        }
                    }
                }
            } else {
                // 共用個室あり・男女混在: パレート境界探索
                const fHighRes = await binarySearchMin(
                    fLow,
                    maxF,
                    (f) => runEval(uMin, mLow, f, `共用個室との配分を探索中 (男子${mLow}/女子${f})`),
                    (res) => res.passed
                );
                const mHighRes = await binarySearchMin(
                    mLow,
                    maxF,
                    (m) => runEval(uMin, m, fLow, `共用個室との配分を探索中 (男子${m}/女子${fLow})`),
                    (res) => res.passed
                );

                if (fHighRes) feasibleList.push(fHighRes);
                if (mHighRes) feasibleList.push(mHighRes);

                const mStart = mLow;
                const mEnd = mHighRes ? mHighRes.counts.maleStalls : maxF;
                let fUpper = fHighRes ? fHighRes.counts.femaleStalls : maxF;

                const span = mEnd - mStart;
                const step = span > 14 ? Math.ceil(span / 14) : 1;

                for (let m = mStart; m <= mEnd; m += step) {
                    const matched = await binarySearchMin(
                        fLow,
                        fUpper,
                        (f) => runEval(uMin, m, f, `パレート最適解を探索中 (男子${m}/女子${f})`),
                        (res) => res.passed
                    );
                    if (matched) {
                        feasibleList.push(matched);
                        fUpper = Math.min(maxF, matched.counts.femaleStalls + 1);
                    }
                }
            }

            // 男子小便器が1台のときは 0台（個室合流）も確認
            if (uMin === 1 && hasMale && hasLight) {
                const mAlt = s > 0 ? mLow : Math.max(mLow, 1);
                const fAlt = hasFemale ? fLow : 0;
                const noUrinalRes = await runEval(0, mAlt, fAlt, '小便器なし構成を検証中');
                if (noUrinalRes.passed) {
                    feasibleList.push(noUrinalRes);
                }
            }

            // 重複除外とソート
            const uniqueMap = new Map();
            for (let i = 0; i < feasibleList.length; i++) {
                const item = feasibleList[i];
                const k = `${item.counts.maleUrinals}_${item.counts.maleStalls}_${item.counts.femaleStalls}`;
                if (!uniqueMap.has(k)) uniqueMap.set(k, item);
            }

            const sortedFeasible = Array.from(uniqueMap.values()).sort((a, b) => {
                if (a.totalFixtures !== b.totalFixtures) return a.totalFixtures - b.totalFixtures;
                if (Math.abs(a.worstMetric - b.worstMetric) > 0.05) return a.worstMetric - b.worstMetric;
                const aStalls = a.counts.maleStalls + a.counts.femaleStalls;
                const bStalls = b.counts.maleStalls + b.counts.femaleStalls;
                return aStalls - bStalls;
            });

            let achieved = sortedFeasible.length > 0;
            let best = null;
            let candidates = [];

            if (achieved) {
                best = sortedFeasible[0];
                candidates = sortedFeasible.slice(0, 5);
            } else {
                const uFallback = (hasMale && hasLight) ? maxF : 0;
                const mFallback = (hasMale && hasHeavy) ? maxF : 0;
                const fFallback = hasFemale ? maxF : 0;
                best = await runEval(uFallback, mFallback, fFallback, '上限構成を評価中');
                achieved = best.passed;
                candidates = [best];
            }

            onProgress({
                evalCount,
                phase: '代表シミュレーション結果を生成中',
                percent: 98,
                current: best
            });
            await yieldToUi();

            const repState = FixtureOptimizer.buildRepresentativeState(baseConfig, best.counts, options);

            onProgress({
                evalCount,
                phase: '完了',
                percent: 100,
                current: best
            });

            return {
                achieved,
                best,
                candidates,
                representativeState: repState,
                evalCount,
                options
            };
        }

        /**
         * 指定構成の代表シミュレーション結果を生成（③ 結果比較用）
         */
        static buildRepresentativeState(baseConfig, counts, optOptions) {
            const isBurst = baseConfig.arrivalPattern === 'burst';
            const precisionDef = OptimizerPrecisionPresets[(optOptions && optOptions.precision)] || OptimizerPrecisionPresets.standard;
            const durationSeconds = isBurst
                ? (Math.max(1, Number(baseConfig.burstDurationMinutes) || 20) * 60 + 3600)
                : Math.max(60, (optOptions && optOptions.durationSeconds) || precisionDef.durationSeconds);

            const repEngine = new SimulationEngine();
            repEngine.init(Object.assign({}, baseConfig, counts), createSeededRng(104729));
            const rep = repEngine.runFastSimulation(durationSeconds);
            return rep.state;
        }
    }

    ns.FixtureOptimizer = FixtureOptimizer;
})(window.ToiletSim = window.ToiletSim || {});
