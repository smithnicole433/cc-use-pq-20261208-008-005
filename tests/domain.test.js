import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCommunity,listServices,isOpen,parseClock,timeLabel,pointInDay,summarizeService} from '../domain/community.js';
import {makeNetwork,findJourney,eligibleJourney,groupSteps} from '../domain/journey.js';
import {verifyWindows,availableWindows,chooseWindow,groupByPart,nextWindow} from '../domain/appointments.js';
import {planItinerary,conflictLabels} from '../domain/itinerary.js';

test('synthetic directory is deterministic and scale changes only requested records',()=>{
  const base=createCommunity();
  const large=createCommunity({extra:100});
  assert.equal(base.services.length,7);
  assert.equal(large.services.length,107);
  assert.equal(new Set(large.services.map(item=>item.id)).size,107);
  assert.deepEqual(large.services.slice(0,7),base.services);
  assert.deepEqual(large.graph,base.graph);
  assert.deepEqual(large.windows,base.windows);
  base.services[0].title='changed';
  assert.equal(createCommunity().services[0].title,'社区食堂');
  assert.throws(()=>createCommunity({extra:-1}),/规模/);
  assert.throws(()=>createCommunity({extra:5001}),/规模/);
  assert.throws(()=>createCommunity({closedEdges:['missing']}),/未知通道/);
});

test('week and minute boundaries validate, opening is half-open',()=>{
  const care=createCommunity().services.find(item=>item.id==='care');
  assert.equal(isOpen(care,1,539),false);
  assert.equal(isOpen(care,1,540),true);
  assert.equal(isOpen(care,5,1019),true);
  assert.equal(isOpen(care,5,1020),false);
  assert.equal(isOpen(care,6,600),false);
  assert.deepEqual(pointInDay(7,1439),{day:7,minutes:1439});
  for(const [day,minute] of [[0,600],[8,600],[1,1440],[1,-1],[1.1,500]]) {
    assert.throws(()=>pointInDay(day,minute),/日期/);
  }
  assert.equal(timeLabel(0),'00:00');
  assert.equal(timeLabel(1439),'23:59');
  assert.equal(parseClock('09:35'),575);
  assert.throws(()=>parseClock('9:35'),/时刻/);
  assert.throws(()=>parseClock('24:00'),/时刻/);
  assert.throws(()=>parseClock('09:60'),/时刻/);
});

test('directory combines open, accessibility, category and text and returns independent summaries',()=>{
  const {services}=createCommunity();
  const results=listServices(services,{day:1,minutes:600,category:'照料',openOnly:true,accessibleOnly:true,text:'康复'});
  assert.deepEqual(results.map(item=>item.id),['care','exercise']);
  const weekend=listServices(services,{day:7,minutes:600,category:'照料',openOnly:true});
  assert.equal(weekend.length,0);
  const closed=listServices(services,{day:7,minutes:600,category:'照料'});
  assert.equal(closed.length,2);
  const recreation=listServices(services,{day:1,minutes:600,category:'休闲',accessibleOnly:true});
  assert.deepEqual(recreation.map(item=>item.id),['garden']);
  const all=listServices(services,{day:1,minutes:600});
  const summary=summarizeService(all[0]);
  assert.deepEqual(summary,all[0]);
  summary.days.pop();
  assert.equal(all[0].days.length,7);
  assert.throws(()=>listServices(services,{day:1,minutes:600,category:'不存在'}),/类别/);
});

test('walking and step-free networks choose valid routes with time cost',()=>{
  const {graph,services}=createCommunity();
  const network=makeNetwork(graph);
  const target=services.find(item=>item.id==='care');
  const walking=eligibleJourney(network,target,{day:1,minutes:600,from:'gate',mode:'walk'});
  const accessible=eligibleJourney(network,target,{day:1,minutes:600,from:'gate',mode:'stepfree'});
  assert.equal(walking.status,'reachable');
  assert.equal(accessible.status,'reachable');
  assert.equal(accessible.service,'care');
  assert.ok(accessible.steps.some(step=>step.kind==='lift'));
  assert.ok(!accessible.steps.some(step=>step.kind==='stairs'));
  assert.equal(accessible.nodes[0].id,'gate');
  assert.equal(accessible.nodes.at(-1).id,'care');
  assert.equal(accessible.arrival,36000+accessible.seconds);
  assert.equal(accessible.seconds,accessible.steps.reduce((sum,step)=>sum+step.seconds+step.waitSeconds,0));
  assert.equal(accessible.serviceOpen,true);
  assert.ok(accessible.seconds>=walking.seconds);
  assert.deepEqual(groupSteps(accessible).flatMap(item=>item.stops),accessible.steps.map(step=>step.label));
});

test('closed elevator distinguishes step-free impossibility and walking alternative',()=>{
  const {graph,services}=createCommunity({closedEdges:['edge-8']});
  const network=makeNetwork(graph);
  const service=services.find(item=>item.id==='care');
  const accessible=eligibleJourney(network,service,{day:1,minutes:600,from:'gate',mode:'stepfree'});
  assert.equal(accessible.status,'unreachable');
  assert.equal(accessible.seconds,null);
  assert.deepEqual(accessible.steps,[]);
  const walk=eligibleJourney(network,service,{day:1,minutes:600,from:'gate',mode:'walk'});
  assert.equal(walk.status,'reachable');
  assert.ok(walk.steps.some(step=>step.kind==='stairs'));
  assert.ok(!walk.steps.some(step=>step.kind==='lift'));
  const terrace=services.find(item=>item.id==='terrace');
  const disallowed=eligibleJourney(network,terrace,{day:1,minutes:600,from:'gate',mode:'stepfree'});
  assert.equal(disallowed.status,'inaccessible');
  assert.deepEqual(groupSteps(disallowed),[]);
});

test('arrival after closing and before opening differ, same-node journey is valid',()=>{
  const {graph,services}=createCommunity();
  const network=makeNetwork(graph);
  const care=services.find(item=>item.id==='care');
  const late=eligibleJourney(network,care,{day:1,minutes:1019,from:'gate',mode:'stepfree'});
  assert.equal(late.status,'reachable');
  assert.equal(late.serviceOpen,false);
  assert.equal(late.waitMinutes,null);
  const early=eligibleJourney(network,care,{day:1,minutes:480,from:'gate',mode:'stepfree'});
  assert.equal(early.serviceOpen,false);
  assert.ok(early.waitMinutes>0);
  const weekend=eligibleJourney(network,care,{day:7,minutes:600,from:'gate',mode:'stepfree'});
  assert.equal(weekend.serviceOpen,false);
  assert.equal(weekend.waitMinutes,null);
  const zero=findJourney(network,'gate','gate',36000,'walk');
  assert.equal(zero.seconds,0);
  assert.equal(zero.arrival,36000);
  assert.deepEqual(zero.steps,[]);
  assert.deepEqual(zero.nodes.map(item=>item.id),['gate']);
  assert.throws(()=>findJourney(network,'x','gate',100,'walk'),/起终点/);
  assert.throws(()=>findJourney(network,'gate','gate',-1,'walk'),/时间/);
  assert.throws(()=>findJourney(network,'gate','gate',100,'bike'),/方式/);
});

test('graph permits waiting for future opening but cannot arrive through a closed edge',()=>{
  const graph={version:'synthetic',nodes:[
    {id:'a',label:'a',x:0,y:0,floor:0},{id:'b',label:'b',x:1,y:1,floor:0},
    {id:'c',label:'c',x:2,y:2,floor:0},
  ],edges:[
    {id:'ab',from:'a',to:'b',seconds:30,kind:'walk',opens:10,closes:20},
    {id:'bc',from:'b',to:'c',seconds:30,kind:'walk',opens:12,closes:20},
    {id:'ac',from:'a',to:'c',seconds:200,kind:'walk',opens:11,closes:20},
  ]};
  const network=makeNetwork(graph);
  const journey=findJourney(network,'a','c',600);
  assert.equal(journey.arrival,750);
  assert.equal(journey.seconds,150);
  assert.deepEqual(journey.steps.map(step=>step.id),['ab','bc']);
  assert.deepEqual(journey.steps.map(step=>step.waitSeconds),[0,90]);
  const reverse=findJourney(network,'c','a',600);
  assert.equal(reverse.status,'reachable');
  assert.equal(findJourney(network,'a','c',1195).status,'unreachable');
});

test('graph rejects malformed identities, geometry, and edges before route decisions',()=>{
  const {graph}=createCommunity();
  assert.throws(()=>makeNetwork({...graph,nodes:[graph.nodes[0],graph.nodes[0]]}),/节点/);
  assert.throws(()=>makeNetwork({...graph,nodes:[{...graph.nodes[0],x:101}]}),/节点/);
  assert.throws(()=>makeNetwork({...graph,edges:[{...graph.edges[0],from:'unknown'}]}),/通道/);
  assert.throws(()=>makeNetwork({...graph,edges:[{...graph.edges[0],seconds:0}]}),/通道/);
  assert.throws(()=>makeNetwork({...graph,edges:[{...graph.edges[0],opens:100,closes:90}]}),/通道/);
  assert.throws(()=>makeNetwork({...graph,edges:[{...graph.edges[0],kind:'swim'}]}),/通道/);
  assert.throws(()=>makeNetwork({...graph,edges:[graph.edges[0],graph.edges[0]]}),/通道/);
  assert.throws(()=>makeNetwork(null),/路线图/);
});

test('availability respects arrival boundary, capacity, and same-day schedule',()=>{
  const {services,windows}=createCommunity();
  assert.equal(verifyWindows(windows,services),windows);
  const meal=services.find(item=>item.id==='canteen');
  const items=availableWindows(windows,meal,{day:1,minutes:620,people:2,travelSeconds:90});
  assert.deepEqual(items.map(item=>item.id),['breakfast','lunch-a','lunch-b']);
  assert.deepEqual(items.map(item=>item.available),[false,true,false]);
  assert.equal(items[0].reason,'已错过');
  assert.equal(items[2].reason,'余量不足');
  assert.equal(items[1].waitSeconds,2310);
  assert.equal(nextWindow(items).id,'lunch-a');
  assert.equal(chooseWindow(items,'lunch-a').id,'lunch-a');
  assert.throws(()=>chooseWindow(items,'lunch-b'),/不可办理/);
  const late=availableWindows(windows,meal,{day:1,minutes:689,travelSeconds:60});
  assert.equal(late.find(item=>item.id==='lunch-a').available,false);
  const before=availableWindows(windows,meal,{day:1,minutes:689,travelSeconds:59});
  assert.equal(before.find(item=>item.id==='lunch-a').available,true);
  const group=availableWindows(windows,meal,{day:1,minutes:620,people:10});
  assert.equal(nextWindow(group),null);
  const care=services.find(item=>item.id==='care');
  assert.deepEqual(availableWindows(windows,care,{day:6,minutes:600}),[]);
  assert.deepEqual(groupByPart(availableWindows(windows,care,{day:1,minutes:600})).map(item=>item.label),['上午','下午']);
  assert.throws(()=>availableWindows(windows,care,{day:1,minutes:600,people:0}),/人数/);
});

test('window input validation rejects schedule outside service and overbooking',()=>{
  const {services,windows}=createCommunity();
  const first=windows[0];
  assert.throws(()=>verifyWindows([first,{...first}],services),/时段/);
  assert.throws(()=>verifyWindows([{...first,service:'unknown'}],services),/时段/);
  assert.throws(()=>verifyWindows([{...first,start:0}],services),/时段/);
  assert.throws(()=>verifyWindows([{...first,end:900}],services),/时段/);
  assert.throws(()=>verifyWindows([{...first,remaining:first.capacity+1}],services),/时段/);
  assert.throws(()=>verifyWindows([{...first,remaining:-1}],services),/时段/);
  assert.throws(()=>verifyWindows([{...first,days:[0]}],services),/时段/);
  assert.throws(()=>verifyWindows(null,services),/缺少/);
});

test('itinerary chains legs from actual position and completion with waits carried forward',()=>{
  const {graph,services,windows}=createCommunity();
  const network=makeNetwork(graph);
  const plan=planItinerary(network,services,windows,{day:1,minutes:630,from:'gate',mode:'walk',
    stops:[{service:'help',stayMinutes:20},{service:'canteen',stayMinutes:30},{service:'exercise',stayMinutes:40}]});
  assert.equal(plan.status,'ok');
  assert.equal(plan.suggested,false);
  assert.deepEqual(plan.order,['help','canteen','exercise']);
  assert.deepEqual(plan.legs.map(leg=>leg.route.nodes.map(node=>node.id)),[
    ['gate','lobby','hall','desk'],
    ['desk','hall','meal'],
    ['meal','hall','lift1','lift2','upper','therapy'],
  ]);
  assert.equal(plan.legs[0].arrive,37880);
  assert.equal(plan.legs[0].window.id,'desk-am');
  assert.equal(plan.legs[0].finish,39080);
  assert.equal(plan.legs[1].depart,39080);
  assert.equal(plan.legs[1].from,'desk');
  assert.equal(plan.legs[1].window.id,'lunch-a');
  assert.equal(plan.legs[1].start,39600);
  assert.equal(plan.legs[1].wait,476);
  assert.equal(plan.legs[2].depart,41400);
  assert.equal(plan.legs[2].window.id,'therapy-pm');
  assert.equal(plan.legs[2].start,50400);
  assert.equal(plan.finish,52800);
  assert.equal(plan.conflict,null);
  assert.deepEqual(plan.remaining,[]);
  for(let index=1;index<plan.legs.length;index++) {
    assert.equal(plan.legs[index].depart,plan.legs[index-1].finish);
    assert.equal(plan.legs[index].from,plan.legs[index-1].room);
  }
});

test('suggested order avoids shorter-looking infeasible sequences and matches brute force',()=>{
  const {graph,services,windows}=createCommunity();
  const network=makeNetwork(graph);
  const stops=[{service:'canteen',stayMinutes:30},{service:'help',stayMinutes:20},{service:'exercise',stayMinutes:40}];
  const fixed=planItinerary(network,services,windows,{day:1,minutes:630,from:'gate',mode:'walk',stops});
  assert.equal(fixed.status,'conflict');
  assert.equal(fixed.conflict.kind,'window');
  const suggested=planItinerary(network,services,windows,{day:1,minutes:630,from:'gate',mode:'walk',order:'suggest',stops});
  assert.equal(suggested.status,'ok');
  assert.equal(suggested.suggested,true);
  assert.deepEqual(suggested.order,['help','canteen','exercise']);
  assert.equal(suggested.finish,52800);
  const five=[...stops,{service:'care',stayMinutes:20},{service:'parking',stayMinutes:10}];
  five[2]={service:'exercise',stayMinutes:35};
  const best=planItinerary(network,services,windows,{day:1,minutes:630,from:'gate',mode:'walk',order:'suggest',stops:five});
  assert.equal(best.status,'ok');
  assert.equal(best.finish,best.legs.at(-1).finish);
  assert.deepEqual([...best.order].sort(),['canteen','care','exercise','help','parking']);
  const permute=items=>items.length<2?[items]:items.flatMap((item,index)=>
    permute([...items.slice(0,index),...items.slice(index+1)]).map(rest=>[item,...rest]));
  const finishes=permute(five).map(candidate=>planItinerary(network,services,windows,
    {day:1,minutes:630,from:'gate',mode:'walk',stops:candidate})).filter(result=>result.status==='ok')
    .map(result=>result.finish);
  assert.equal(best.finish,Math.min(...finishes));
});

test('itinerary flags window, closed, capacity, unreachable and inaccessible conflicts',()=>{
  const {graph,services,windows}=createCommunity();
  const network=makeNetwork(graph);
  const tight=planItinerary(network,services,windows,{day:1,minutes:850,from:'gate',mode:'stepfree',
    stops:[{service:'care',stayMinutes:30},{service:'exercise',stayMinutes:45}]});
  assert.equal(tight.status,'conflict');
  assert.equal(tight.conflict.kind,'window');
  assert.equal(tight.conflict.index,1);
  assert.equal(tight.legs[1].arrive,52992);
  assert.ok(tight.legs[1].arrive<900*60);
  assert.equal(tight.legs[1].conflict.message,conflictLabels.window);
  const relaxed=planItinerary(network,services,windows,{day:1,minutes:850,from:'gate',mode:'stepfree',
    stops:[{service:'care',stayMinutes:30},{service:'exercise',stayMinutes:15}]});
  assert.equal(relaxed.status,'ok');
  const late=planItinerary(network,services,windows,{day:1,minutes:800,from:'gate',mode:'walk',
    stops:[{service:'canteen',stayMinutes:30},{service:'garden',stayMinutes:20}]});
  assert.equal(late.conflict.kind,'closed');
  assert.equal(late.conflict.index,0);
  assert.deepEqual(late.remaining,['garden']);
  const weekend=planItinerary(network,services,windows,{day:7,minutes:600,from:'gate',mode:'walk',
    stops:[{service:'canteen',stayMinutes:30},{service:'care',stayMinutes:20}]});
  assert.equal(weekend.conflict.kind,'closed');
  const group=planItinerary(network,services,windows,{day:1,minutes:850,from:'gate',mode:'walk',people:12,
    stops:[{service:'care',stayMinutes:20},{service:'exercise',stayMinutes:30}]});
  assert.equal(group.conflict.kind,'capacity');
  assert.deepEqual(group.remaining,['exercise']);
  const alone=planItinerary(network,services,windows,{day:1,minutes:850,from:'gate',mode:'walk',
    stops:[{service:'care',stayMinutes:20},{service:'exercise',stayMinutes:15}]});
  assert.equal(alone.status,'ok');
  const blocked=createCommunity({closedEdges:['edge-8']});
  const cut=planItinerary(makeNetwork(blocked.graph),blocked.services,blocked.windows,
    {day:1,minutes:630,from:'gate',mode:'stepfree',
      stops:[{service:'canteen',stayMinutes:30},{service:'care',stayMinutes:30}]});
  assert.equal(cut.status,'conflict');
  assert.equal(cut.conflict.kind,'unreachable');
  assert.equal(cut.legs[1].route.status,'unreachable');
  assert.equal(cut.legs[1].arrive,null);
  const stairsOnly=planItinerary(network,services,windows,{day:1,minutes:600,from:'gate',mode:'stepfree',
    stops:[{service:'garden',stayMinutes:20},{service:'terrace',stayMinutes:15}]});
  assert.equal(stairsOnly.conflict.kind,'inaccessible');
  assert.equal(stairsOnly.legs[1].route,null);
  const overstay=planItinerary(network,services,windows,{day:1,minutes:1180,from:'north',mode:'walk',
    stops:[{service:'garden',stayMinutes:30},{service:'parking',stayMinutes:10}]});
  assert.equal(overstay.conflict.kind,'window');
});

test('itinerary validates stops, party size, order mode and timing inputs',()=>{
  const {graph,services,windows}=createCommunity();
  const network=makeNetwork(graph);
  const base={day:1,minutes:600,from:'gate',mode:'walk',
    stops:[{service:'canteen',stayMinutes:30},{service:'help',stayMinutes:20}]};
  assert.throws(()=>planItinerary(network,services,windows,{...base,stops:[{service:'canteen'}]}),/二至五项/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,stops:[
    {service:'canteen'},{service:'help'},{service:'care'},{service:'garden'},{service:'parking'},{service:'exercise'},
  ]}),/二至五项/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,stops:[{service:'canteen'},{service:'canteen'}]}),/服务/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,stops:[{service:'canteen'},{service:'missing'}]}),/服务/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,stops:[{service:'canteen',stayMinutes:4},{service:'help'}]}),/停留/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,stops:[{service:'canteen',stayMinutes:241},{service:'help'}]}),/停留/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,people:0}),/人数/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,order:'random'}),/顺序/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,mode:'bike'}),/方式/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,from:'roof'}),/入口/);
  assert.throws(()=>planItinerary(network,services,windows,{...base,minutes:1440}),/日期/);
  assert.throws(()=>planItinerary(null,services,windows,base),/路线图/);
  const defaulted=planItinerary(network,services,windows,{day:1,minutes:600,from:'gate',
    stops:[{service:'canteen'},{service:'parking'}]});
  assert.equal(defaulted.mode,'walk');
  assert.equal(defaulted.legs[0].stayMinutes,30);
});
