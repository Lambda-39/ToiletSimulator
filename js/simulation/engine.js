(function (ns) {
    'use strict';

    const { Gender, ToiletType, AgentState, ToiletState, DefaultConfig, BurstShapePresets, DistributionUtils } = ns;

    const EPS = 1e-6;

    class Agent {
        constructor(id, gender, usageType, startWaitTime) {
            this.id = id;
            this.gender = gender;
            this.usageType = usageType;
            this.state = AgentState.WAITING;
            this.startWaitTime = startWaitTime;
        }
    }

    class Toilet {
        constructor(id, type) {
            this.id = id;
            this.type = type;
            this.state = ToiletState.VACANT;
            this.occupiedBy = null;
            this.usageProgress = 0;
            this.usageDuration = 0;
            this.currentUsageTime = 0;
            this.usageEndTime = 0;
            this.cooldownDuration = 0;
            this.cooldownRemaining = 0;
            this.cooldownEndTime = 0;
        }
    }

    class SimulationEngine {
        constructor() {
            this.params = Object.assign({}, DefaultConfig);
            this.agentMap = new Map();
            this.nextAgentId = 1;
            this.toilets = [];
            this.toiletsByType = {
                [ToiletType.MALE_STALL]: [],
                [ToiletType.MALE_URINAL]: [],
                [ToiletType.FEMALE_STALL]: [],
                [ToiletType.SHARED_STALL]: []
            };
            this.toiletCounts = {
                [ToiletType.MALE_STALL]: 0,
                [ToiletType.MALE_URINAL]: 0,
                [ToiletType.FEMALE_STALL]: 0,
                [ToiletType.SHARED_STALL]: 0
            };
            this.waitingList = {
                maleUrinal: [],
                maleStall: [],
                femaleStall: []
            };
            this.currentTime = 0;
            this.completedWaits = [];
            this.unservedCount = 0;
            this.rng = Math.random;

            this.arrivalPattern = 'steady';
            this.totalArrivalRate = 0;
            this.arrivalThresholds = [];
            this.nextArrivalTime = Number.POSITIVE_INFINITY;

            this.burstSchedule = [];
            this.burstIndex = 0;
            this.burstDurationSeconds = 1200;

            this.distParams = {};
        }

        /**
         * イベント・幕間ラッシュ時の発生需要を共通の施設係数・基準回数から算出（頭打ちなし）
         * @param {Object} config
         */
        static computeBurstDemand(config) {
            const totalAgents = Math.max(0, Math.floor(Number(config.totalAgents) || 0));
            const rawRatio = config.genderRatio !== undefined ? Number(config.genderRatio) : DefaultConfig.genderRatio;
            const ratio = Math.min(100, Math.max(0, Number.isFinite(rawRatio) ? rawRatio : DefaultConfig.genderRatio));
            const freq = Math.max(0.1, Number(config.frequencyMultiplier) || 1.0);
            const visitsLight = Math.max(0, Number(config.visitsLightPerDay) || 0);
            const visitsHeavy = Math.max(0, Number(config.visitsHeavyPerDay) || 0);
            const totalVisitsPerDay = visitsLight + visitsHeavy;
            const burstMin = Math.max(1, Number(config.burstDurationMinutes) || DefaultConfig.burstDurationMinutes);
            const activeMinutes = (Number(config.ACTIVE_HOURS) || DefaultConfig.ACTIVE_HOURS) * 60;

            const perAgentRate = (totalVisitsPerDay * freq * burstMin) / activeMinutes;
            const totalBurstUsers = Math.round(totalAgents * perAgentRate);
            const burstMale = Math.round(totalBurstUsers * (ratio / 100));
            const burstFemale = totalBurstUsers - burstMale;
            const heavyProb = totalVisitsPerDay > 0 ? (visitsHeavy / totalVisitsPerDay) : 0;
            const lightProb = totalVisitsPerDay > 0 ? (visitsLight / totalVisitsPerDay) : 0;

            return {
                totalAgents,
                ratio,
                freq,
                visitsLight,
                visitsHeavy,
                totalVisitsPerDay,
                burstMin,
                perAgentRate,
                totalBurstUsers,
                burstMale,
                burstFemale,
                heavyProb,
                lightProb,
                hasLight: visitsLight > 0,
                hasHeavy: visitsHeavy > 0
            };
        }

        /**
         * 設定値から不足している設備の警告リストを返す
         * @param {Object} config
         * @param {Object} [options]
         * @returns {string[]}
         */
        static getFacilityWarnings(config, options) {
            const warnings = [];
            const isOptimizerMode = !!(options && options.isOptimizerMode);
            const maleUrinals = Number(config.maleUrinals) || 0;
            const maleStalls = Number(config.maleStalls) || 0;
            const femaleStalls = Number(config.femaleStalls) || 0;
            const sharedStalls = Number(config.sharedStalls) || 0;
            const genderRatio = config.genderRatio !== undefined ? Number(config.genderRatio) : DefaultConfig.genderRatio;
            const ratio = Math.min(100, Math.max(0, Number.isFinite(genderRatio) ? genderRatio : DefaultConfig.genderRatio));
            const totalAgents = Math.max(0, Math.floor(Number(config.totalAgents) || 0));

            if (totalAgents === 0) {
                warnings.push('利用者数が 0 人に設定されているため、待ち行列は発生しません。');
                return warnings;
            }

            const visitsLight = Math.max(0, Number(config.visitsLightPerDay) || 0);
            const visitsHeavy = Math.max(0, Number(config.visitsHeavyPerDay) || 0);
            const hasLight = visitsLight > 0;
            const hasHeavy = visitsHeavy > 0;

            if (!hasLight && !hasHeavy) {
                warnings.push('基準利用回数（小・大）がともに 0 回のため、利用は発生しません。');
                return warnings;
            }

            const isBurst = config.arrivalPattern === 'burst';
            let maleCount;
            let femaleCount;

            if (isBurst) {
                const d = SimulationEngine.computeBurstDemand(config);
                maleCount = d.burstMale;
                femaleCount = d.burstFemale;
                if (d.totalBurstUsers === 0) {
                    warnings.push('ラッシュ中の発生人数が 0 人のため、待ち行列は発生しません。');
                    return warnings;
                }
            } else {
                maleCount = Math.floor(totalAgents * (ratio / 100));
                femaleCount = totalAgents - maleCount;
            }

            if (isOptimizerMode) {
                return warnings;
            }

            if (maleCount > 0 && hasHeavy && (maleStalls + sharedStalls) === 0) {
                warnings.push('男性用個室・共用個室がともに 0 台のため、男性（大）が利用できません。');
            }
            if (maleCount > 0 && hasLight && (maleUrinals + maleStalls + sharedStalls) === 0) {
                warnings.push('男性が利用できる設備が 0 台のため、男性（小）が利用できません。');
            }
            if (femaleCount > 0 && (femaleStalls + sharedStalls) === 0) {
                warnings.push('女性用個室・共用個室がともに 0 台のため、女性が利用できません。');
            }

            return warnings;
        }

        /**
         * エンジンを初期化
         * @param {Object} config
         * @param {Function} [rngFn]
         */
        init(config, rngFn) {
            this.rng = typeof rngFn === 'function' ? rngFn : Math.random;
            this.params = Object.assign({}, DefaultConfig, config || {});

            this.toilets = [];
            this.toiletsByType = {
                [ToiletType.MALE_STALL]: [],
                [ToiletType.MALE_URINAL]: [],
                [ToiletType.FEMALE_STALL]: [],
                [ToiletType.SHARED_STALL]: []
            };
            this.toiletCounts = {
                [ToiletType.MALE_STALL]: 0,
                [ToiletType.MALE_URINAL]: 0,
                [ToiletType.FEMALE_STALL]: 0,
                [ToiletType.SHARED_STALL]: 0
            };

            this.agentMap.clear();
            this.nextAgentId = 1;
            this.currentTime = 0;
            this.completedWaits = [];
            this.unservedCount = 0;
            this.resetQueues();

            // 切断対数正規分布のパラメータを事前計算（平均値自動補正付き）
            const maxDur = this.params.MAX_USAGE_DURATION;
            this.distParams = {
                maleLight: DistributionUtils.solveTruncatedLogNormalParams(this.params.durationMaleLight, this.params.CV_LIGHT, maxDur),
                maleHeavy: DistributionUtils.solveTruncatedLogNormalParams(this.params.durationMaleHeavy, this.params.CV_HEAVY, maxDur),
                femaleLight: DistributionUtils.solveTruncatedLogNormalParams(this.params.durationFemaleLight, this.params.CV_LIGHT, maxDur),
                femaleHeavy: DistributionUtils.solveTruncatedLogNormalParams(this.params.durationFemaleHeavy, this.params.CV_HEAVY, maxDur)
            };

            // トイレ生成
            let idCounter = 1;
            const addToilets = (count, type) => {
                const safeCount = Math.max(0, Math.floor(Number(count) || 0));
                for (let i = 0; i < safeCount; i++) {
                    const t = new Toilet(idCounter++, type);
                    this.toilets.push(t);
                    this.toiletsByType[type].push(t);
                }
                this.toiletCounts[type] = this.toiletsByType[type].length;
            };
            addToilets(this.params.maleStalls, ToiletType.MALE_STALL);
            addToilets(this.params.maleUrinals, ToiletType.MALE_URINAL);
            addToilets(this.params.femaleStalls, ToiletType.FEMALE_STALL);
            addToilets(this.params.sharedStalls, ToiletType.SHARED_STALL);

            // 到着モデル構築
            const totalAgents = Math.max(0, Math.floor(Number(this.params.totalAgents) || 0));
            const ratio = Math.min(100, Math.max(0, Number(this.params.genderRatio) || 0));
            const maleCount = Math.floor(totalAgents * (ratio / 100));
            const femaleCount = totalAgents - maleCount;

            this.arrivalPattern = this.params.arrivalPattern === 'burst' ? 'burst' : 'steady';
            this.burstSchedule = [];
            this.burstIndex = 0;

            if (this.arrivalPattern === 'burst') {
                const demand = SimulationEngine.computeBurstDemand(this.params);
                this.burstDurationSeconds = demand.burstMin * 60;
                const heavyProb = demand.heavyProb;
                const burstMale = demand.burstMale;
                const burstFemale = demand.burstFemale;
                const shapeDef = BurstShapePresets[this.params.burstShape] || BurstShapePresets.early;

                const sampleGammaInt = (k) => {
                    let sum = 0;
                    for (let i = 0; i < k; i++) {
                        const u = Math.max(1e-12, 1 - this.rng());
                        sum -= Math.log(u);
                    }
                    return sum;
                };

                const sampleBeta = (alpha, beta) => {
                    if (alpha === 1 && beta === 1) return this.rng();
                    const ga = sampleGammaInt(alpha);
                    const gb = sampleGammaInt(beta);
                    const denom = ga + gb;
                    return denom > 0 ? ga / denom : 0.5;
                };

                for (let i = 0; i < burstMale; i++) {
                    const usageType = this.rng() < heavyProb ? 'HEAVY' : 'LIGHT';
                    const t = sampleBeta(shapeDef.alpha, shapeDef.beta) * this.burstDurationSeconds;
                    this.burstSchedule.push({ time: t, gender: Gender.MALE, usageType });
                }
                for (let i = 0; i < burstFemale; i++) {
                    const usageType = this.rng() < heavyProb ? 'HEAVY' : 'LIGHT';
                    const t = sampleBeta(shapeDef.alpha, shapeDef.beta) * this.burstDurationSeconds;
                    this.burstSchedule.push({ time: t, gender: Gender.FEMALE, usageType });
                }

                this.burstSchedule.sort((a, b) => a.time - b.time);
                this.totalArrivalRate = 0;
                this.nextArrivalTime = Number.POSITIVE_INFINITY;
            } else {
                const freq = Math.max(0.1, Number(this.params.frequencyMultiplier) || 1.0);
                const visitsLight = Math.max(0, Number(this.params.visitsLightPerDay) || 0);
                const visitsHeavy = Math.max(0, Number(this.params.visitsHeavyPerDay) || 0);
                const activeSeconds = this.params.ACTIVE_HOURS * 3600;

                const rML = (maleCount * visitsLight * freq) / activeSeconds;
                const rMH = (maleCount * visitsHeavy * freq) / activeSeconds;
                const rFL = (femaleCount * visitsLight * freq) / activeSeconds;
                const rFH = (femaleCount * visitsHeavy * freq) / activeSeconds;

                this.totalArrivalRate = rML + rMH + rFL + rFH;
                if (this.totalArrivalRate > 0) {
                    const c1 = rML / this.totalArrivalRate;
                    const c2 = (rML + rMH) / this.totalArrivalRate;
                    const c3 = (rML + rMH + rFL) / this.totalArrivalRate;
                    this.arrivalThresholds = [
                        { p: c1, gender: Gender.MALE, usageType: 'LIGHT' },
                        { p: c2, gender: Gender.MALE, usageType: 'HEAVY' },
                        { p: c3, gender: Gender.FEMALE, usageType: 'LIGHT' },
                        { p: 1.0, gender: Gender.FEMALE, usageType: 'HEAVY' }
                    ];
                    this.nextArrivalTime = this.sampleNextPoissonTime(0);
                } else {
                    this.arrivalThresholds = [];
                    this.nextArrivalTime = Number.POSITIVE_INFINITY;
                }
            }
        }

        resetQueues() {
            this.waitingList = {
                maleUrinal: [],
                maleStall: [],
                femaleStall: []
            };
        }

        sampleNextPoissonTime(fromTime) {
            if (this.totalArrivalRate <= 0) return Number.POSITIVE_INFINITY;
            const u = Math.min(1 - 1e-12, Math.max(1e-12, 1 - this.rng()));
            return fromTime - Math.log(u) / this.totalArrivalRate;
        }

        pickPoissonCategory() {
            const r = this.rng();
            for (let i = 0; i < this.arrivalThresholds.length; i++) {
                if (r <= this.arrivalThresholds[i].p) {
                    return this.arrivalThresholds[i];
                }
            }
            return this.arrivalThresholds[this.arrivalThresholds.length - 1];
        }

        sampleUsageDuration(distKey) {
            const p = this.distParams[distKey];
            if (!p) return 30;
            for (let attempt = 0; attempt < 64; attempt++) {
                const u = Math.max(1e-12, 1 - this.rng());
                const v = this.rng();
                const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
                const val = Math.exp(p.mu + p.sigma * z);
                if (val <= p.maxVal) return Math.max(1, val);
            }
            return p.maxVal;
        }

        /**
         * 指定時刻まで離散イベントジャンプで厳密に進行（通常再生・高速最適化で共通利用）
         * @param {number} targetEnd
         * @param {boolean} stopOnBurstDone
         * @param {number} maxEvents
         */
        _advanceUntil(targetEnd, stopOnBurstDone, maxEvents) {
            const isBurst = this.arrivalPattern === 'burst';
            const urinalCooldown = Math.max(0, Number(this.params.intervalUrinal) || 0);
            const stallCooldown = Math.max(0, Number(this.params.intervalStall) || 0);
            let events = 0;

            while (this.currentTime < targetEnd && events < maxEvents) {
                if (stopOnBurstDone && this.isBurstCompleted()) {
                    break;
                }

                let nextTime = targetEnd;

                if (isBurst) {
                    if (this.burstIndex < this.burstSchedule.length) {
                        const tArr = this.burstSchedule[this.burstIndex].time;
                        if (tArr < nextTime) nextTime = tArr;
                    }
                } else {
                    if (this.nextArrivalTime < nextTime) nextTime = this.nextArrivalTime;
                }

                for (let i = 0; i < this.toilets.length; i++) {
                    const t = this.toilets[i];
                    if (t.state === ToiletState.CLEANING && t.cooldownEndTime < nextTime) {
                        nextTime = t.cooldownEndTime;
                    } else if (t.state === ToiletState.OCCUPIED && t.occupiedBy !== null && t.usageEndTime < nextTime) {
                        nextTime = t.usageEndTime;
                    }
                }

                if (nextTime < this.currentTime) {
                    nextTime = this.currentTime;
                }

                const hasArrivalAtNext = isBurst
                    ? (this.burstIndex < this.burstSchedule.length && this.burstSchedule[this.burstIndex].time <= nextTime + EPS)
                    : (this.nextArrivalTime <= nextTime + EPS);

                const hasToiletAtNext = this.toilets.some(t =>
                    (t.state === ToiletState.CLEANING && t.cooldownEndTime <= nextTime + EPS) ||
                    (t.state === ToiletState.OCCUPIED && t.occupiedBy !== null && t.usageEndTime <= nextTime + EPS)
                );

                if (nextTime >= targetEnd && !hasArrivalAtNext && !hasToiletAtNext) {
                    this.currentTime = targetEnd;
                    break;
                }

                this.currentTime = nextTime;

                // 1. トイレ完了・交代処理
                for (let i = 0; i < this.toilets.length; i++) {
                    const toilet = this.toilets[i];
                    if (toilet.state === ToiletState.CLEANING && this.currentTime + EPS >= toilet.cooldownEndTime) {
                        toilet.cooldownRemaining = 0;
                        toilet.cooldownDuration = 0;
                        toilet.cooldownEndTime = 0;
                        toilet.state = ToiletState.VACANT;
                    } else if (toilet.state === ToiletState.OCCUPIED && toilet.occupiedBy !== null && this.currentTime + EPS >= toilet.usageEndTime) {
                        this.agentMap.delete(toilet.occupiedBy);
                        toilet.occupiedBy = null;
                        toilet.usageProgress = 0;
                        toilet.currentUsageTime = 0;
                        toilet.usageDuration = 0;
                        toilet.usageEndTime = 0;

                        const cooldown = toilet.type === ToiletType.MALE_URINAL ? urinalCooldown : stallCooldown;
                        if (cooldown > 0) {
                            toilet.cooldownDuration = cooldown;
                            toilet.cooldownRemaining = cooldown;
                            toilet.cooldownEndTime = this.currentTime + cooldown;
                            toilet.state = ToiletState.CLEANING;
                        } else {
                            toilet.cooldownDuration = 0;
                            toilet.cooldownRemaining = 0;
                            toilet.cooldownEndTime = 0;
                            toilet.state = ToiletState.VACANT;
                        }
                    }
                }

                // 2. 到着処理
                if (isBurst) {
                    while (this.burstIndex < this.burstSchedule.length &&
                        this.burstSchedule[this.burstIndex].time <= this.currentTime + EPS) {
                        const ev = this.burstSchedule[this.burstIndex++];
                        this.spawnArrival(ev.gender, ev.usageType, this.currentTime);
                    }
                } else {
                    let arrivalGuard = 0;
                    while (this.nextArrivalTime <= this.currentTime + EPS && arrivalGuard < 10000) {
                        const cat = this.pickPoissonCategory();
                        if (cat) {
                            this.spawnArrival(cat.gender, cat.usageType, this.currentTime);
                        }
                        this.nextArrivalTime = this.sampleNextPoissonTime(this.nextArrivalTime);
                        arrivalGuard++;
                    }
                }

                // 3. 空きトイレへの割り当て
                this.assignToilets();
                events++;
            }

            // 終了時点のトイレ進捗を整合
            for (let i = 0; i < this.toilets.length; i++) {
                const t = this.toilets[i];
                if (t.state === ToiletState.OCCUPIED && t.occupiedBy !== null) {
                    t.currentUsageTime = Math.max(0, t.usageDuration - Math.max(0, t.usageEndTime - this.currentTime));
                    t.usageProgress = t.usageDuration > 0 ? Math.min(1, t.currentUsageTime / t.usageDuration) : 1;
                } else if (t.state === ToiletState.CLEANING) {
                    t.cooldownRemaining = Math.max(0, t.cooldownEndTime - this.currentTime);
                }
            }
        }

        /**
         * 指定時間だけシミュレーションを進行
         * @param {number} deltaTimeSeconds
         */
        tick(deltaTimeSeconds) {
            if (!Number.isFinite(deltaTimeSeconds) || deltaTimeSeconds <= 0) return;
            const targetEnd = this.currentTime + deltaTimeSeconds;
            const stopOnBurstDone = this.arrivalPattern === 'burst' && this.burstSchedule.length > 0;
            this._advanceUntil(targetEnd, stopOnBurstDone, 5000);
        }

        spawnArrival(gender, usageType, arrivalTime) {
            if (gender === Gender.MALE && usageType === 'LIGHT') {
                const urinalCount = this.toiletCounts[ToiletType.MALE_URINAL] || 0;
                if (urinalCount > 0) {
                    const agent = new Agent(this.nextAgentId++, gender, usageType, arrivalTime);
                    this.agentMap.set(agent.id, agent);
                    this.waitingList.maleUrinal.push(agent.id);
                    return;
                }
            }

            const ownType = gender === Gender.MALE ? ToiletType.MALE_STALL : ToiletType.FEMALE_STALL;
            const ownQueue = gender === Gender.MALE ? this.waitingList.maleStall : this.waitingList.femaleStall;
            const ownCount = this.toiletCounts[ownType] || 0;
            const sharedCount = this.toiletCounts[ToiletType.SHARED_STALL] || 0;

            if (ownCount === 0 && sharedCount === 0) {
                this.unservedCount++;
                return;
            }

            const agent = new Agent(this.nextAgentId++, gender, usageType, arrivalTime);
            this.agentMap.set(agent.id, agent);
            ownQueue.push(agent.id);
        }

        assignToilets() {
            const assignQueue = (toiletType, queue) => {
                if (queue.length === 0) return;
                const list = this.toiletsByType[toiletType] || [];
                for (let i = 0; i < list.length && queue.length > 0; i++) {
                    const toilet = list[i];
                    if (toilet.state === ToiletState.VACANT) {
                        const agentId = queue.shift();
                        const agent = this.agentMap.get(agentId);
                        this.startUsage(toilet, agent);
                    }
                }
            };

            // 1. 専用設備を優先割り当て
            assignQueue(ToiletType.MALE_URINAL, this.waitingList.maleUrinal);
            assignQueue(ToiletType.MALE_STALL, this.waitingList.maleStall);
            assignQueue(ToiletType.FEMALE_STALL, this.waitingList.femaleStall);

            // 2. 共用個室が空いたら、男女個室待ち列の先頭のうちより長く待っている方を案内
            const sharedList = this.toiletsByType[ToiletType.SHARED_STALL] || [];
            if (sharedList.length === 0) return;

            for (let i = 0; i < sharedList.length; i++) {
                const toilet = sharedList[i];
                if (toilet.state !== ToiletState.VACANT) continue;

                const mLen = this.waitingList.maleStall.length;
                const fLen = this.waitingList.femaleStall.length;
                if (mLen === 0 && fLen === 0) break;

                let chosenQueue;
                if (mLen > 0 && fLen === 0) {
                    chosenQueue = this.waitingList.maleStall;
                } else if (fLen > 0 && mLen === 0) {
                    chosenQueue = this.waitingList.femaleStall;
                } else {
                    const mHead = this.agentMap.get(this.waitingList.maleStall[0]);
                    const fHead = this.agentMap.get(this.waitingList.femaleStall[0]);
                    const mTime = mHead ? mHead.startWaitTime : Infinity;
                    const fTime = fHead ? fHead.startWaitTime : Infinity;

                    if (mTime < fTime - EPS) {
                        chosenQueue = this.waitingList.maleStall;
                    } else if (fTime < mTime - EPS) {
                        chosenQueue = this.waitingList.femaleStall;
                    } else {
                        chosenQueue = mLen >= fLen ? this.waitingList.maleStall : this.waitingList.femaleStall;
                    }
                }

                const agentId = chosenQueue.shift();
                const agent = this.agentMap.get(agentId);
                this.startUsage(toilet, agent);
            }
        }

        startUsage(toilet, agent) {
            if (!agent) return;

            toilet.occupiedBy = agent.id;
            toilet.state = ToiletState.OCCUPIED;

            let distKey;
            if (agent.gender === Gender.FEMALE) {
                distKey = agent.usageType === 'LIGHT' ? 'femaleLight' : 'femaleHeavy';
            } else {
                distKey = agent.usageType === 'LIGHT' ? 'maleLight' : 'maleHeavy';
            }
            const duration = this.sampleUsageDuration(distKey);

            toilet.usageDuration = duration;
            toilet.currentUsageTime = 0;
            toilet.usageProgress = 0;
            toilet.usageEndTime = this.currentTime + duration;

            agent.state = AgentState.USING;

            if (agent.startWaitTime !== undefined) {
                const waitTime = Math.max(0, this.currentTime - agent.startWaitTime);
                this.completedWaits.push({
                    gender: agent.gender,
                    usageType: agent.usageType,
                    duration: waitTime,
                    queueTime: agent.startWaitTime
                });
                agent.startWaitTime = undefined;
            }
        }

        isBurstCompleted() {
            if (this.arrivalPattern !== 'burst') return false;
            if (this.burstIndex < this.burstSchedule.length) return false;
            if (this.waitingList.maleUrinal.length > 0 ||
                this.waitingList.maleStall.length > 0 ||
                this.waitingList.femaleStall.length > 0) {
                return false;
            }
            for (let i = 0; i < this.toilets.length; i++) {
                if (this.toilets[i].state === ToiletState.OCCUPIED) return false;
            }
            return true;
        }

        getState() {
            const getAgentInfo = (id) => {
                const a = this.agentMap.get(id);
                return a ? { gender: a.gender, usageType: a.usageType } : null;
            };

            const mapWaitingList = (ids) => {
                const result = [];
                for (let i = 0; i < ids.length; i++) {
                    const info = getAgentInfo(ids[i]);
                    if (info) result.push(info);
                }
                return result;
            };

            const waitingAgents = {
                maleUrinal: mapWaitingList(this.waitingList.maleUrinal),
                maleStall: mapWaitingList(this.waitingList.maleStall),
                femaleStall: mapWaitingList(this.waitingList.femaleStall)
            };

            const maleWaiting = waitingAgents.maleUrinal.length + waitingAgents.maleStall.length;
            const femaleWaiting = waitingAgents.femaleStall.length;

            const queues = {
                maleUrinal: waitingAgents.maleUrinal.length,
                maleStall: waitingAgents.maleStall.length,
                femaleStall: waitingAgents.femaleStall.length,
                total: maleWaiting + femaleWaiting,
                maleWaiting,
                femaleWaiting
            };

            const byType = {
                [ToiletType.MALE_URINAL]: { occupied: 0, cleaning: 0, total: 0, rate: 0 },
                [ToiletType.MALE_STALL]: { occupied: 0, cleaning: 0, total: 0, rate: 0 },
                [ToiletType.SHARED_STALL]: { occupied: 0, cleaning: 0, total: 0, rate: 0 },
                [ToiletType.FEMALE_STALL]: { occupied: 0, cleaning: 0, total: 0, rate: 0 }
            };

            let totalOccupied = 0;
            let totalCleaning = 0;

            const toilets = this.toilets.map(t => {
                const agentInfo = t.occupiedBy !== null ? getAgentInfo(t.occupiedBy) : null;
                const bucket = byType[t.type];
                if (bucket) {
                    bucket.total++;
                    if (t.state === ToiletState.OCCUPIED) {
                        bucket.occupied++;
                        totalOccupied++;
                    } else if (t.state === ToiletState.CLEANING) {
                        bucket.cleaning++;
                        totalCleaning++;
                    }
                }

                const cooldownProgress = (t.state === ToiletState.CLEANING && t.cooldownDuration > 0)
                    ? Math.max(0, Math.min(1, t.cooldownRemaining / t.cooldownDuration))
                    : 0;

                return {
                    id: t.id,
                    type: t.type,
                    state: t.state,
                    occupied: t.occupiedBy !== null,
                    progress: t.usageProgress,
                    cooldownProgress,
                    agentGender: agentInfo ? agentInfo.gender : null,
                    agentUsageType: agentInfo ? agentInfo.usageType : null
                };
            });

            Object.keys(byType).forEach(key => {
                const b = byType[key];
                b.rate = b.total > 0 ? Math.round((b.occupied / b.total) * 100) : 0;
            });

            const totalToilets = this.toilets.length;
            const utilization = {
                occupied: totalOccupied,
                cleaning: totalCleaning,
                total: totalToilets,
                rate: totalToilets > 0 ? Math.round((totalOccupied / totalToilets) * 100) : 0,
                byType
            };

            return {
                time: this.currentTime,
                toilets,
                queues,
                waitingAgents,
                utilization,
                completedWaits: this.completedWaits,
                completedCount: this.completedWaits.length,
                unservedCount: this.unservedCount,
                arrivalPattern: this.arrivalPattern,
                burstTotal: this.burstSchedule.length,
                burstArrived: this.burstIndex,
                burstDurationSeconds: this.burstDurationSeconds,
                isBurstDone: this.isBurstCompleted()
            };
        }

        /**
         * 離散イベントジャンプによる高速シミュレーション（最適化探索用）
         * @param {number} durationSeconds
         * @returns {{ state: Object, effectiveWaits: Array, simulatedSeconds: number }}
         */
        runFastSimulation(durationSeconds) {
            const isBurst = this.arrivalPattern === 'burst';
            const targetEnd = isBurst
                ? Math.max(this.burstDurationSeconds + 3600, Number(durationSeconds) || 0)
                : Math.max(0, Number(durationSeconds) || 0);

            this._advanceUntil(targetEnd, isBurst, 1000000);

            const effectiveWaits = this.completedWaits.slice();
            this.agentMap.forEach((a) => {
                if (a.state === AgentState.WAITING && a.startWaitTime !== undefined) {
                    effectiveWaits.push({
                        gender: a.gender,
                        usageType: a.usageType,
                        duration: Math.max(0, this.currentTime - a.startWaitTime),
                        queueTime: a.startWaitTime
                    });
                }
            });

            return {
                state: this.getState(),
                effectiveWaits,
                simulatedSeconds: this.currentTime
            };
        }
    }

    ns.SimulationEngine = SimulationEngine;
})(window.ToiletSim = window.ToiletSim || {});
