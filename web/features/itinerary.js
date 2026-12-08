import {make,button,field,select,marker} from '../dom.js';
import {entrances,timeLabel,parseClock} from '../../domain/community.js';
import {makeNetwork,groupSteps,edgeLabels} from '../../domain/journey.js';
import {planItinerary,minStay,maxStay,maxStops} from '../../domain/itinerary.js';

const days=Array.from({length:7},(_,i)=>({value:i+1,label:'周'+['一','二','三','四','五','六','日'][i]}));

function legText(leg) {
  const parts=['抵达 '+timeLabel(Math.floor(leg.arrive/60))];
  if(leg.start!==null) {
    parts.push('开始 '+timeLabel(Math.floor(leg.start/60)));
    parts.push('完成 '+timeLabel(Math.floor(leg.finish/60)));
  }
  if(leg.window) parts.push('时段 '+leg.window.label);
  if(leg.wait>0) parts.push('等待 '+Math.ceil(leg.wait/60)+' 分钟');
  return parts.join(' · ');
}

function render(output,services,result) {
  output.dataset.status=result.status;
  output.dataset.order=result.order.join(',');
  output.dataset.finish=result.finish===null?'':String(result.finish);
  output.dataset.conflict=result.conflict?result.conflict.kind:'';
  const fragment=document.createDocumentFragment();
  if(result.status==='ok') {
    fragment.append(make('h3','预计 '+timeLabel(Math.floor(result.finish/60))+' 完成全部办理'),
      make('p','通行 '+Math.ceil(result.travelSeconds/60)+' 分钟 · 等待 '+Math.ceil(result.waitSeconds/60)+' 分钟'
        +(result.suggested?' · 已按建议顺序安排':'')));
  } else {
    fragment.append(make('h3','行程存在冲突：第'+(result.conflict.index+1)+'站 '+result.conflict.message));
  }
  const list=make('ol','',{class:'legs'});
  result.legs.forEach((leg,index)=>{
    const item=make('li','',{class:'leg','data-leg':String(index+1)});
    item.dataset.service=leg.service;
    item.dataset.arrive=leg.arrive===null?'':String(leg.arrive);
    item.dataset.start=leg.start===null?'':String(leg.start);
    item.dataset.finish=leg.finish===null?'':String(leg.finish);
    item.dataset.window=leg.window?leg.window.id:'';
    item.dataset.conflict=leg.conflict?leg.conflict.kind:'';
    item.dataset.path=leg.route&&leg.route.status==='reachable'
      ?leg.route.nodes.map(node=>node.id).join(','):'';
    item.append(make('strong','第'+(index+1)+'站 · '+leg.title+'（停留 '+leg.stayMinutes+' 分钟）'));
    if(leg.arrive!==null) item.append(make('p',legText(leg)));
    if(leg.route&&leg.route.status==='reachable'&&leg.route.steps.length) {
      const directions=make('ol','',{class:'directions'});
      for(const group of groupSteps(leg.route)) {
        directions.append(make('li',edgeLabels[group.kind]+' · '+group.stops.join(' → ')+'（'
          +group.seconds+'秒'+(group.waitSeconds?'，等待 '+group.waitSeconds+' 秒':'')+'）',
          {'data-kind':group.kind}));
      }
      item.append(directions);
    }
    if(leg.conflict) item.append(make('p',leg.conflict.message,{class:'conflict',role:'status'}));
    list.append(item);
  });
  fragment.append(list);
  for(const id of result.remaining) {
    const service=services.find(item=>item.id===id);
    fragment.append(make('p','未能安排：'+(service?service.title:id),{class:'pending','data-pending':id}));
  }
  output.replaceChildren(fragment);
}

export function mountItinerary(container,{services,criteria,graph,windows}) {
  const network=makeNetwork(graph);
  const root=make('section','',{class:'feature itinerary-feature','data-feature':'journey'});
  const header=make('header','',{class:'feature-heading'});
  header.append(make('h2','行程规划'),make('p','选择二至五项服务，按出发时刻串联一趟可实际完成的办理行程。'));
  const day=select(days,'journey-day',criteria.day);
  const clock=make('input','',{type:'time',id:'journey-clock',value:timeLabel(criteria.minutes)});
  const origin=select(entrances,'journey-origin','gate');
  const mode=select([{value:'walk',label:'步行'},{value:'stepfree',label:'无台阶'}],'journey-mode','walk');
  const party=make('input','',{type:'number',id:'journey-people',min:1,max:12,value:1});
  const order=select([{value:'fixed',label:'固定顺序'},{value:'suggest',label:'建议顺序'}],'journey-order','fixed');
  const form=make('form','',{class:'inline-form'});
  const planButton=button('规划行程','plan-itinerary');
  form.append(field('日期',day),field('出发时刻',clock),field('出发入口',origin),
    field('出行模式',mode),field('人数',party),field('访问顺序',order),planButton);
  const picker=make('div','',{id:'stop-picker',class:'picker'});
  for(const service of services) {
    const box=make('input','',{type:'checkbox','data-pick':service.id});
    const item=make('label','',{class:'pick'});
    item.append(box,make('span',service.title+' · '+service.category));
    picker.append(item);
  }
  const stopList=make('ol','',{id:'stop-list'});
  const output=make('div','',{id:'itinerary-result','aria-live':'polite'});
  output.dataset.status='';
  output.append(make('p','勾选服务加入行程，可调整停留时长与顺序。'));
  root.append(header,form,make('h3','选择服务'),picker,make('h3','行程停靠'),stopList,output);
  const stops=[];
  function currentPlan() {
    return {
      day:Number(day.value),
      minutes:parseClock(clock.value),
      from:origin.value,
      mode:mode.value,
      people:Number(party.value),
      order:order.value,
      stops:stops.map(stop=>({service:stop.service.id,stayMinutes:stop.stayMinutes})),
    };
  }
  function replan() {
    if(stops.length<2||stops.length>maxStops) {
      output.dataset.status='';
      output.dataset.order='';
      output.dataset.finish='';
      output.dataset.conflict='';
      output.replaceChildren(make('p',stops.length?'再选择至少一项服务后即可规划。':'勾选服务加入行程，可调整停留时长与顺序。'));
      return;
    }
    marker('journey-plan-begin');
    try {
      render(output,services,planItinerary(network,services,windows,currentPlan()));
    } catch(error) {
      output.dataset.status='error';
      output.dataset.finish='';
      output.dataset.conflict='';
      output.replaceChildren(make('p',error.message,{role:'alert'}));
    }
    marker('journey-plan-end');
  }
  function drawStops() {
    stopList.replaceChildren();
    stops.forEach((stop,index)=>{
      const item=make('li','',{});
      const stay=make('input','',{type:'number',min:minStay,max:maxStay,value:stop.stayMinutes,
        'data-stay-for':stop.service.id});
      stay.addEventListener('input',()=>{
        const value=Number(stay.value);
        if(Number.isInteger(value)&&value>=minStay&&value<=maxStay) {
          stop.stayMinutes=value;
          replan();
        }
      });
      const up=button('上移',undefined,{'data-move':'up','data-id':stop.service.id});
      const down=button('下移',undefined,{'data-move':'down','data-id':stop.service.id});
      up.disabled=index===0;
      down.disabled=index===stops.length-1;
      item.append(make('span',stop.service.title),field('停留分钟',stay),up,down);
      stopList.append(item);
    });
    for(const box of picker.querySelectorAll('input[type=checkbox]')) {
      box.disabled=!box.checked&&stops.length>=maxStops;
    }
    planButton.disabled=stops.length<2;
  }
  picker.addEventListener('change',event=>{
    const box=event.target.closest('[data-pick]');
    if(!box) return;
    const service=services.find(item=>item.id===box.dataset.pick);
    if(!service) return;
    if(box.checked) {
      if(stops.length>=maxStops) {
        box.checked=false;
        return;
      }
      stops.push({service,stayMinutes:30});
    } else {
      const index=stops.findIndex(stop=>stop.service.id===service.id);
      if(index>=0) stops.splice(index,1);
    }
    drawStops();
    replan();
  });
  stopList.addEventListener('click',event=>{
    const control=event.target.closest('[data-move]');
    if(!control) return;
    const index=stops.findIndex(stop=>stop.service.id===control.dataset.id);
    const target=index+(control.dataset.move==='up'?-1:1);
    if(index<0||target<0||target>=stops.length) return;
    [stops[index],stops[target]]=[stops[target],stops[index]];
    drawStops();
    replan();
  });
  for(const control of [day,clock,origin,mode,party,order]) {
    control.addEventListener('change',replan);
  }
  planButton.addEventListener('click',replan);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    replan();
  });
  container.replaceChildren(root);
  drawStops();
}
