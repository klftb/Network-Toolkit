import React, { useState, useEffect, useRef } from 'react';
import { Route as RouteIcon, Download, Play, Square, AlertCircle } from 'lucide-react';
import { downloadReport, cn } from '../lib/utils';
import { addHistory } from '../lib/history';
import { ToolComponentProps } from '../types';

interface HopData {
  id: number;
  ip: string;
  host?: string;
  rtt1?: string;
  rtt2?: string;
  rtt3?: string;
  // MTR stats
  sent: number;
  lost: number;
  loss: number; // percentage
  best?: number;
  avg?: number;
  worst?: number;
  last?: number;
}

export function TracertTool({ onExportReady }: ToolComponentProps) {
  const [target, setTarget] = useState('');
  const [loading, setLoading] = useState(false);
  const [mtrMode, setMtrMode] = useState(false);
  const [hops, setHops] = useState<HopData[]>([]);
  const [runningMtr, setRunningMtr] = useState(false);

  const hopsRef = useRef<HopData[]>([]);
  const mtrIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const mtrSessionRef = useRef(0);
  const mtrAbortRef = useRef<AbortController | null>(null);
  const traceSessionRef = useRef(0);
  const eventSourceRef = useRef<EventSource | null>(null);
  const mtrStartTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    hopsRef.current = hops;
  }, [hops]);

  // Clean up SSE and MTR timers on unmount
  useEffect(() => {
    return () => {
      traceSessionRef.current += 1;
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      stopMtr();
    };
  }, []);

  const handleTrace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target.trim()) return;

    const currentTraceSession = ++traceSessionRef.current;
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    stopMtr();
    setLoading(true);
    setHops([]);
    hopsRef.current = [];
    
    try {
      const cleanTarget = target.trim();
      const eventSource = new EventSource(`/api/traceroute?target=${encodeURIComponent(cleanTarget)}`);
      eventSourceRef.current = eventSource;
      
      let finalHopsCount = 0;

      eventSource.onmessage = (event) => {
        if (traceSessionRef.current !== currentTraceSession) {
          eventSource.close();
          return;
        }
        let data: any;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (data.type === 'hop') {
           const h = data.hop;
           const parsedRtt1 = h.ip && h.ip !== '*' && h.rtt1 ? parseFloat(h.rtt1) : NaN;
           const initialRtt = Number.isFinite(parsedRtt1) ? parsedRtt1 : undefined;
           setHops(prev => {
             const newHop: HopData = {
               id: h.hop || prev.length + 1,
               ip: h.ip || '*',
               host: h.host || (h.ip ? undefined : '*'),
               rtt1: h.rtt1,
               rtt2: h.rtt2,
               rtt3: h.rtt3,
               sent: h.ip && h.ip !== '*' ? 3 : 0,
               lost: 0,
               loss: 0,
               best: initialRtt,
               avg: initialRtt,
               worst: initialRtt,
               last: initialRtt,
             };
             
             const next = [...prev];
             const idx = next.findIndex(x => x && x.id === newHop.id);
             if (idx > -1) {
                 next[idx] = newHop;
             } else {
                 next.push(newHop);
                 next.sort((a,b) => a.id - b.id);
             }
             finalHopsCount = next.length;
             return next;
           });
        } else if (data.type === 'close') {
           eventSource.close();
           if (eventSourceRef.current === eventSource) {
             eventSourceRef.current = null;
           }
           setLoading(false);
           // Trim empty hops trailing at the end if the route reached destination early
           if (data.maxHopReached) {
              setHops(prev => {
                const pruned = prev.filter(h => h && h.id <= data.maxHopReached);
                finalHopsCount = pruned.length;
                return pruned;
              });
           }
           if (mtrMode) {
              if (mtrStartTimerRef.current) clearTimeout(mtrStartTimerRef.current);
              mtrStartTimerRef.current = setTimeout(() => {
                 if (traceSessionRef.current === currentTraceSession) {
                   startMtr();
                 }
              }, 100);
           }
           
           addHistory({
             toolId: 'tracert',
             toolName: mtrMode ? 'MTR诊断' : '路由追踪',
             target: cleanTarget,
             summary: `追踪完成，共经过 ${finalHopsCount} 跳`
           });
        } else if (data.type === 'error') {
           console.warn("MTR Error:", data.error);
           eventSource.close();
           if (eventSourceRef.current === eventSource) {
             eventSourceRef.current = null;
           }
           setLoading(false);
           setHops(prev => {
              const errHop = { id: prev.length + 1, ip: '', host: data.error, sent: 0, lost: 100, loss: 100 };
              return [...prev, errHop];
           });
        }
      };

      eventSource.onerror = (err) => {
         console.warn("SSE Error:", err);
         eventSource.close();
         if (eventSourceRef.current === eventSource) {
           eventSourceRef.current = null;
         }
         if (traceSessionRef.current === currentTraceSession) {
           setLoading(false);
         }
      };
    } catch (err: any) {
      console.warn("Trace error:", err);
      setLoading(false);
    }
  };

  const startMtr = () => {
    stopMtr();
    const myMtrSession = ++mtrSessionRef.current;
    const abortController = new AbortController();
    mtrAbortRef.current = abortController;
    setRunningMtr(true);

    const runRound = async () => {
      if (mtrSessionRef.current !== myMtrSession) return;
      const currentHops = hopsRef.current;

      for (const hop of currentHops) {
         if (mtrSessionRef.current !== myMtrSession) return;
         if (!hop || hop.ip === '*' || !hop.ip) continue;

         try {
            const resp = await fetch('/api/ping', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ target: hop.ip, protocol: 'icmp' }),
              signal: abortController.signal
            });
            const data = await resp.json();

            if (mtrSessionRef.current !== myMtrSession) return;

            setHops(prev => {
               const idx = prev.findIndex(h => h && h.id === hop.id && h.ip === hop.ip);
               if (idx === -1) return prev;

               const newHops = [...prev];
               const targetHop = { ...newHops[idx] };

               const prevSent = Number.isFinite(targetHop.sent) ? targetHop.sent : 0;
               const prevLost = Number.isFinite(targetHop.lost) ? targetHop.lost : 0;
               targetHop.sent = prevSent + 1;

               if (!data.alive) {
                  // Packet lost
                  targetHop.lost = prevLost + 1;
                  targetHop.loss = (targetHop.lost / targetHop.sent) * 100;
               } else {
                  // Packet received
                  const parsed = parseFloat(data.time);
                  const rtt = Number.isFinite(parsed) && parsed > 0 ? parsed : 1; // 1 if <1ms
                  targetHop.last = rtt;
                  targetHop.lost = prevLost;

                  if (targetHop.best === undefined || !Number.isFinite(targetHop.best) || rtt < targetHop.best) targetHop.best = rtt;
                  if (targetHop.worst === undefined || !Number.isFinite(targetHop.worst) || rtt > targetHop.worst) targetHop.worst = rtt;

                  // Moving average approx
                  if (targetHop.avg === undefined || !Number.isFinite(targetHop.avg)) {
                     targetHop.avg = rtt;
                  } else {
                     targetHop.avg = ((targetHop.avg * prevSent) + rtt) / targetHop.sent;
                  }

                  // Recalculate loss
                  targetHop.loss = (targetHop.lost / targetHop.sent) * 100;
               }

               newHops[idx] = targetHop;
               return newHops;
            });
         } catch (e) {
            // Ignore fetch/abort errors during MTR continuous loop
         }
      }

      if (mtrSessionRef.current === myMtrSession) {
        mtrIntervalRef.current = setTimeout(runRound, 1500);
      }
    };

    mtrIntervalRef.current = setTimeout(runRound, 1500);
  };

  const stopMtr = () => {
    mtrSessionRef.current += 1;
    if (mtrStartTimerRef.current) {
      clearTimeout(mtrStartTimerRef.current);
      mtrStartTimerRef.current = null;
    }
    if (mtrIntervalRef.current) {
      clearTimeout(mtrIntervalRef.current);
      clearInterval(mtrIntervalRef.current);
      mtrIntervalRef.current = null;
    }
    if (mtrAbortRef.current) {
      mtrAbortRef.current.abort();
      mtrAbortRef.current = null;
    }
    setRunningMtr(false);
  };

  const handleExport = () => {
    const header = mtrMode 
        ? `HS\tHost\tSucc%\tLoss%\tSnt\tLast\tAvg\tBest\tWorst` 
        : `Hop\tIP Address\tHost\tRTT1\tRTT2\tRTT3`;
    
    const rows = hops.filter(Boolean).map(h => {
        const lossVal = Number.isFinite(h.loss) ? h.loss : 0;
        if (mtrMode) {
            return `${h.id}\t${h.ip}\t${(100 - lossVal).toFixed(1)}%\t${lossVal.toFixed(1)}%\t${h.sent}\t${typeof h.last === 'number' && Number.isFinite(h.last) ? h.last.toFixed(1) : '*'}\t${typeof h.avg === 'number' && Number.isFinite(h.avg) ? h.avg.toFixed(1) : '*'}\t${typeof h.best === 'number' && Number.isFinite(h.best) ? h.best.toFixed(1) : '*'}\t${typeof h.worst === 'number' && Number.isFinite(h.worst) ? h.worst.toFixed(1) : '*'}`;
        } else {
            return `${h.id}\t${h.ip}\t${h.host || ''}\t${h.rtt1 || '*'}\t${h.rtt2 || '*'}\t${h.rtt3 || '*'}`;
        }
    });

    const report = `=== ${mtrMode ? 'MTR' : 'TraceRoute'} Report ===\nTarget: ${target}\nTime: ${new Date().toLocaleString()}\n\n${header}\n${rows.join('\n')}`;
    downloadReport(mtrMode ? 'MTR' : 'TraceRoute', report);
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-semibold text-slate-800">路由追踪 (Tracert / MTR)</h2>
        <button 
          onClick={handleExport}
          disabled={hops.length === 0}
          className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-[rgba(0,0,0,0.02)] border-none rounded-xl hover:bg-[rgba(0,0,0,0.05)] transition-colors disabled:opacity-50"
        >
          <Download className="w-4 h-4" /> 导出报告
        </button>
      </div>

      <div className="bg-indigo-50 border-none text-indigo-800 p-4 rounded-xl flex gap-3 text-sm">
         <AlertCircle className="w-5 h-5 flex-shrink-0 text-indigo-500" />
         <p>
            <strong>提示：</strong>由于云端执行环境（NAT/防火墙）的网络限制，可能会拦截 ICMP TTL 超时响应导致链路中间节点无法显示 IP（全部为 <code>*</code>）。目标主机的直接探测仍可连通。建议在本地客户端使用 MTR / Tracert 获取完整的路由拓扑。
         </p>
      </div>

      <div className="sub-card p-6">
        <form onSubmit={handleTrace} className="space-y-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="md:w-1/2 space-y-1.5">
              <label className="text-[13px] font-[600] text-slate-700">目标地址 (IP 或 域名)</label>
              <input 
                type="text" 
                value={target}
                onChange={e => setTarget(e.target.value)}
                placeholder="例如: 8.8.8.8 或 google.com"
                className="w-full px-4 py-2.5 border-none rounded-xl focus:ring-2 focus:ring-slate-800 focus:outline-none bg-[rgba(0,0,0,0.02)] text-slate-800 text-[13px]"
              />
            </div>
            
            <div className="space-y-1.5 flex flex-col justify-end">
              <label className="flex items-center gap-2 cursor-pointer h-10 px-4 py-2 border-none rounded-xl hover:bg-[rgba(0,0,0,0.03)] bg-[rgba(0,0,0,0.01)] text-[13px]">
                <input 
                  type="checkbox" 
                  checked={mtrMode} 
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setMtrMode(checked);
                    if (!checked) stopMtr();
                  }}
                  className="rounded border-slate-300 text-slate-800 focus:ring-indigo-500"
                />
                <span className="text-[13px] font-[500] text-slate-700">启用连续诊断 (MTR / WinMTR 模式)</span>
              </label>
            </div>
          </div>
          
          <div className="flex gap-3 pt-2">
             <button 
                type="submit"
                disabled={loading}
                className="flex items-center gap-2 px-6 py-2.5 bg-slate-800 text-white rounded-xl font-medium hover:bg-slate-700 disabled:opacity-50 transition-colors text-[13px] border-none"
             >
                {loading ? <span className="animate-spin text-xl">⟳</span> : <Play className="w-4 h-4" />}
                {loading ? '路由追踪探测中...' : '开始追踪'}
             </button>

             {mtrMode && runningMtr && (
                <button 
                  type="button"
                  onClick={stopMtr}
                  className="flex items-center gap-2 px-6 py-2.5 bg-red-50 text-red-600 rounded-xl font-medium hover:bg-red-100 transition-colors text-[13px] border-none"
               >
                  <Square className="w-4 h-4" fill="currentColor" />
                  停止连续诊断
               </button>
             )}
          </div>
        </form>
      </div>

      <div className="sub-card overflow-hidden min-h-[300px]">
         <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
               <thead className="text-xs text-slate-500 uppercase bg-[#EAEAEA] border-none">
                  <tr>
                     <th className="px-6 py-3">Hop</th>
                     <th className="px-6 py-3 w-1/3">Host / IP</th>
                     {mtrMode ? (
                        <>
                           <th className="px-4 py-3 text-right">Succ%</th>
                           <th className="px-4 py-3 text-right">Loss%</th>
                           <th className="px-4 py-3 text-right">Sent</th>
                           <th className="px-4 py-3 text-right">Last</th>
                           <th className="px-4 py-3 text-right">Avg</th>
                           <th className="px-4 py-3 text-right">Best</th>
                           <th className="px-4 py-3 text-right">Worst</th>
                        </>
                     ) : (
                        <>
                           <th className="px-6 py-3">RTT 1</th>
                           <th className="px-6 py-3">RTT 2</th>
                           <th className="px-6 py-3">RTT 3</th>
                        </>
                     )}
                  </tr>
               </thead>
               <tbody>
                  {hops.length === 0 ? (
                     <tr>
                        <td colSpan={mtrMode ? 9 : 5} className="px-6 py-10 text-center text-slate-500">
                           {loading ? '正在获取链路节点列表...' : '等待开始探测'}
                        </td>
                     </tr>
                  ) : (
                     hops.map((hop, i) => {
                        if (!hop) return null;
                        const lossVal = Number.isFinite(hop.loss) ? hop.loss : 0;
                        const isTimeout = hop.ip === '*' || !hop.ip;
                        return (
                        <tr key={hop.id ?? i} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/50">
                           <td className="px-6 py-3 font-mono text-slate-500">{hop.id}</td>
                           <td className="px-6 py-3">
                              <div className="font-mono font-medium text-slate-800">{hop.ip || '*'}</div>
                              {hop.host && hop.host !== hop.ip && hop.host !== '*' && (
                                 <div className="text-xs text-slate-500 truncate max-w-xs" title={hop.host}>{hop.host}</div>
                              )}
                           </td>
                           {mtrMode ? (
                              <>
                                 <td className={cn(
                                    "px-4 py-3 text-right font-mono",
                                    lossVal < 100 ? "text-green-600 font-medium" : "text-slate-600"
                                 )}>
                                    {isTimeout ? '-' : `${(100 - lossVal).toFixed(1)}%`}
                                 </td>
                                 <td className={cn(
                                    "px-4 py-3 text-right font-mono",
                                    lossVal > 0 ? (lossVal > 10 ? "text-red-500 font-medium" : "text-orange-500") : "text-slate-600"
                                 )}>
                                    {isTimeout ? '(Timeout)' : `${lossVal.toFixed(1)}%`}
                                 </td>
                                 <td className="px-4 py-3 text-right font-mono text-slate-600">{hop.sent || '-'}</td>
                                 <td className="px-4 py-3 text-right font-mono text-slate-900">{typeof hop.last === 'number' && Number.isFinite(hop.last) ? `${hop.last.toFixed(0)} ms` : '-'}</td>
                                 <td className="px-4 py-3 text-right font-mono text-slate-600">{typeof hop.avg === 'number' && Number.isFinite(hop.avg) ? `${hop.avg.toFixed(1)}` : '-'}</td>
                                 <td className="px-4 py-3 text-right font-mono text-slate-600">{typeof hop.best === 'number' && Number.isFinite(hop.best) ? `${hop.best.toFixed(1)}` : '-'}</td>
                                 <td className="px-4 py-3 text-right font-mono text-slate-600">{typeof hop.worst === 'number' && Number.isFinite(hop.worst) ? `${hop.worst.toFixed(1)}` : '-'}</td>
                              </>
                           ) : (
                              <>
                                 <td className="px-6 py-3 font-mono text-slate-600">{hop.rtt1 ? `${hop.rtt1} ms` : '*'}</td>
                                 <td className="px-6 py-3 font-mono text-slate-600">{hop.rtt2 ? `${hop.rtt2} ms` : '*'}</td>
                                 <td className="px-6 py-3 font-mono text-slate-600">{hop.rtt3 ? `${hop.rtt3} ms` : '*'}</td>
                              </>
                           )}
                        </tr>
                        );
                     })
                  )}
               </tbody>
            </table>
         </div>
         {loading && (
             <div className="h-1 w-full bg-indigo-50 overflow-hidden">
                <div className="h-full bg-indigo-500 animate-pulse" style={{ width: '100%', animationDuration: '1s', animationIterationCount: 'infinite' }}></div>
             </div>
         )}
      </div>

    </div>
  );
}
