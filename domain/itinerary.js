import {pointInDay} from './community.js';
import {findJourney} from './journey.js';

export const minStay=5;
export const maxStay=240;
export const maxStops=5;

export const conflictLabels={
  inaccessible:'该服务没有无台阶通道，楼层不可达',
  unreachable:'当前通道无法到达该服务',
  closed:'抵达时服务已关闭',
  capacity:'可办理时段余量不足',
  window:'在开放时段内无法完成办理',
};

function permutations(items) {
  if(items.length<2) return [items];
  const result=[];
  for(let index=0;index<items.length;index++) {
    const rest=[...items.slice(0,index),...items.slice(index+1)];
    for(const tail of permutations(rest)) result.push([items[index],...tail]);
  }
  return result;
}

function evaluateOrder(network,windows,day,minutes,from,mode,people,stops) {
  const legs=[];
  let time=minutes*60;
  let place=from;
  let conflict=null;
  let travelSeconds=0;
  let waitSeconds=0;
  for(let index=0;index<stops.length;index++) {
    const {service,stayMinutes}=stops[index];
    const leg={
      service:service.id,title:service.title,room:service.room,stayMinutes,
      from:place,depart:time,route:null,arrive:null,wait:0,window:null,
      start:null,finish:null,conflict:null,
    };
    legs.push(leg);
    const fail=kind=>{
      leg.conflict={kind,message:conflictLabels[kind]};
      conflict={index,service:service.id,kind,message:leg.conflict.message};
    };
    if(mode==='stepfree'&&!service.accessible) {
      fail('inaccessible');
      break;
    }
    const route=findJourney(network,place,service.room,time,mode);
    leg.route=route;
    if(route.status!=='reachable') {
      fail('unreachable');
      break;
    }
    leg.arrive=route.arrival;
    travelSeconds+=route.seconds;
    if(!service.days.includes(day)||route.arrival>=service.closes*60) {
      fail('closed');
      break;
    }
    const openTime=Math.max(route.arrival,service.opens*60);
    const dayWindows=windows.filter(item=>item.service===service.id&&item.days.includes(day))
      .sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
    if(dayWindows.length) {
      const capable=dayWindows.filter(item=>item.remaining>=people);
      if(!capable.length) {
        fail('capacity');
        break;
      }
      for(const item of capable) {
        const start=Math.max(openTime,item.start*60);
        const finish=start+stayMinutes*60;
        if(finish<=item.end*60&&finish<=service.closes*60) {
          leg.window={id:item.id,label:item.label,start:item.start,end:item.end};
          leg.start=start;
          leg.finish=finish;
          break;
        }
      }
      if(leg.finish===null) {
        fail('window');
        break;
      }
    } else {
      const start=openTime;
      const finish=start+stayMinutes*60;
      if(finish>service.closes*60) {
        fail('window');
        break;
      }
      leg.start=start;
      leg.finish=finish;
    }
    leg.wait=leg.start-leg.arrive;
    waitSeconds+=leg.wait;
    time=leg.finish;
    place=service.room;
  }
  const done=conflict===null;
  return {
    status:done?'ok':'conflict',
    day,departure:minutes,from,mode,people,
    order:stops.map(stop=>stop.service.id),
    legs,
    finish:done?time:null,
    travelSeconds,
    waitSeconds,
    conflict,
    remaining:done?[]:stops.slice(conflict.index+1).map(stop=>stop.service.id),
  };
}

function rankOf(result) {
  return result.status==='ok'
    ?[0,result.finish,result.order.join(',')]
    :[1,-result.conflict.index,result.order.join(',')];
}

function preferred(candidate,current) {
  if(!current) return candidate;
  const a=rankOf(candidate);
  const b=rankOf(current);
  for(let index=0;index<a.length;index++) {
    if(a[index]<b[index]) return candidate;
    if(a[index]>b[index]) return current;
  }
  return current;
}

export function planItinerary(network,services,windows,plan) {
  if(!network||!network.nodes||!network.adjacency) throw new Error('缺少路线图');
  if(!plan||typeof plan!=='object') throw new Error('缺少行程计划');
  const {day,minutes}=pointInDay(plan.day,plan.minutes);
  const mode=plan.mode??'walk';
  if(!['walk','stepfree'].includes(mode)) throw new Error('未知出行方式');
  if(!network.nodes.has(plan.from)) throw new Error('未知出发入口');
  const people=plan.people??1;
  if(!Number.isInteger(people)||people<1||people>12) throw new Error('出行人数无效');
  const order=plan.order??'fixed';
  if(!['fixed','suggest'].includes(order)) throw new Error('未知顺序方式');
  if(!Array.isArray(plan.stops)||plan.stops.length<2||plan.stops.length>maxStops) {
    throw new Error('行程需要二至五项服务');
  }
  const byId=new Map(services.map(service=>[service.id,service]));
  const seen=new Set();
  const stops=plan.stops.map(stop=>{
    const service=stop&&byId.get(stop.service);
    if(!service||seen.has(service.id)) throw new Error('行程服务无效');
    seen.add(service.id);
    const stayMinutes=stop.stayMinutes??30;
    if(!Number.isInteger(stayMinutes)||stayMinutes<minStay||stayMinutes>maxStay) {
      throw new Error('停留时长无效');
    }
    return {service,stayMinutes};
  });
  const candidates=order==='suggest'?permutations(stops):[stops];
  let best=null;
  for(const candidate of candidates) {
    best=preferred(evaluateOrder(network,windows,day,minutes,plan.from,mode,people,candidate),best);
  }
  best.suggested=order==='suggest';
  return best;
}
