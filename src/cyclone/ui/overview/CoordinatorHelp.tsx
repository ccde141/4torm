import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useConsoleText } from '../console/console-text';
import './coordinator-help.css';

export function CoordinatorHelp() {
  const text = useConsoleText();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => { panel.current?.hidePopover(); trigger.current?.focus({ preventScroll: true }); };

  useEffect(() => {
    const hide = () => panel.current?.hidePopover();
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(trigger.current)) hide();
    };
    window.addEventListener('resize', hide);
    window.addEventListener('scroll', scroll, true);
    return () => { window.removeEventListener('resize', hide); window.removeEventListener('scroll', scroll, true); };
  }, []);

  function show() {
    const popup = panel.current, button = trigger.current;
    if (!popup || !button) return;
    popup.showPopover();
    const anchor = button.getBoundingClientRect();
    popup.style.left = `${Math.max(16, Math.min(anchor.right - popup.offsetWidth, window.innerWidth - popup.offsetWidth - 16))}px`;
    popup.style.top = `${Math.max(16, Math.min(anchor.bottom + 10, window.innerHeight - popup.offsetHeight - 16))}px`;
    popup.querySelector('button')?.focus({ preventScroll: true });
  }

  return <>
    <button ref={trigger} type="button" className="cy-coordinator-help__trigger work-control"
      aria-label={text('统筹说明', 'About the coordinator')} title={text('统筹说明', 'About the coordinator')}
      aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
      onClick={() => panel.current?.matches(':popover-open') ? close() : show()}>?</button>
    {createPortal(<div ref={panel} id={id} popover="auto" role="dialog" aria-labelledby={`${id}-title`}
      className="cy-coordinator-help" onToggle={event => setOpen(event.newState === 'open')}>
      <header><h3 id={`${id}-title`}>{text('气旋统筹', 'Cyclone coordinator')}</h3>
        <button type="button" aria-label={text('关闭说明', 'Close help')} onClick={close}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button></header>
      <section><h4>{text('可以做什么', 'What it does')}</h4>
        <p>{text('接收季风交来的任务，在授权范围内组织工作室、安排工位与会议，跟进执行、核验结果并回报。',
          'Receives tasks from Monsoon, organizes workshops, seats and meetings within the granted scope, follows execution, verifies results and reports back.')}</p></section>
      <section><h4>{text('配置模型有什么效果', 'What the model setting changes')}</h4>
        <p>{text('选择统筹用来理解目标、安排工作和汇报结果的模型，适用于整个气旋，不会替换季风或各工位已有的模型。',
          'Chooses the model the coordinator uses to understand goals, organize work and report results across Cyclone. It does not replace models assigned to Monsoon or individual seats.')}</p>
        <small>{text('“已配置”表示模型选择已保存；连接是否可用由实际调用结果确认。',
          '“Configured” means the model selection is saved. Connection availability is confirmed by actual calls.')}</small></section>
      <section><h4>{text('在哪里看它的工作', 'Where to follow its work')}</h4>
        <p>{text('点击最近事务，可按来源会话查看来信、统筹思考和工具记录。这里是只读窗口，补充要求请回到对应的季风会话。',
          'Open a recent request to read incoming instructions, coordinator reasoning and tool records by source conversation. This view is read only; send further instructions in the linked Monsoon conversation.')}</p></section>
    </div>, document.body)}
  </>;
}
