import {get} from './api.js';
import {ServiceError} from './api.js';
import {action,box,button,heading,node,p} from './dom.js';

function describe(range) {
  return range?range.from+'–'+range.through+' 秒':'未安排';
}

export async function quietPanel(host,work) {
  const detail=box();
  const fromField=node('input',{type:'number',min:0,max:24,step:1,value:work.window.from,name:'quiet-from'});
  const throughField=node('input',{type:'number',min:0,max:24,step:1,value:work.window.through,name:'quiet-through'});
  async function apply(from,through) {
    detail.textContent='正在核对安静时段…';
    try {
      const res=await fetch('/api/room/'+work.id+'/quiet',{
        method:'POST',
        headers:{'content-type':'application/json','x-operation':crypto.randomUUID()},
        body:JSON.stringify({revision:work.revision,from,through}),
      });
      const data=await res.json();
      if(!res.ok) throw new ServiceError(res,data);
      work.revision=data.revision;
      render(data.quiet);
    } catch(error) {
      if(error instanceof ServiceError) detail.replaceChildren(p(error.message,{class:'problem'}),
        ...(error.details?.reasons??[]).map(reason=>p(reason,{class:'hint'})));
      else detail.textContent='安静条件办理中断，请重试。';
    }
  }
  function render(receipt) {
    const rows=[];
    rows.push(p('本工位安静时段：'+describe(work.quiet)));
    rows.push(p('相邻工位安静时段：'+(work.neighbors.length
      ?work.neighbors.map(row=>row.title+' '+describe(row.window)).join('；')
      :'暂无占用')));
    rows.push(p('已登记互扰片段：'+(work.interference.length
      ?work.interference.map(describe).join('、'):'无')));
    if(receipt) {
      if(receipt.granted) {
        work.quiet=receipt.window;
        rows.push(p('安静时段 '+describe(receipt.window)+' 已确认，可与相邻工位错峰并行。',
          {'data-quiet-grant':true,class:'hint'}));
      } else {
        work.interference=receipt.allInterference;
        rows.push(p(receipt.message,{'data-quiet-conflict':true,class:'problem'}));
        rows.push(p('占用方：'+receipt.holders.map(row=>row.title+' '+describe(row.window)).join('；')));
        if(receipt.interference.length)
          rows.push(p('本次重叠互扰片段：'+receipt.interference.map(describe).join('、')+
            '，已登记，不计入样机漏报。',{'data-quiet-cross':true}));
        rows.push(p('实际听清范围：'+(receipt.heard.length?receipt.heard.map(describe).join('、'):'无')));
        const next=receipt.window;
        rows.push(action(button('改用推荐时段 '+describe(next),()=>apply(next.from,next.through),
          {'data-quiet-next':true})));
      }
    }
    detail.replaceChildren(...rows);
  }
  // 面板打开只拉一次本工位安静条件，不读取未受影响体验位的历史
  const board=await get('room/'+work.id+'/quiet');
  work.quiet=board.quiet;
  work.interference=board.interference;
  work.neighbors=board.neighbors;
  const request=work.window;
  host.replaceChildren(
    heading(3,'相邻工位安静条件',{'data-quiet':true}),
    p('安静任务按秒级时段错开，互扰片段会登记串音，不会算作样机漏报。',{class:'hint'}),
    node('fieldset',{},node('legend',{},'申请安静时段（秒）'),
      node('label',{},'开始',fromField),node('label',{},'结束',throughField)),
    action(button('申请填写的安静时段（当前采样窗口 '+describe(request)+'）',
      ()=>apply(fromField.valueAsNumber,throughField.valueAsNumber),{'data-quiet-apply':true})),
    detail,
  );
  render(null);
}
