import type {KeyboardEvent} from 'react';

/** A deliberate Enter, excluding IME selection and key auto-repeat. */
export function isSubmitEnter(event:KeyboardEvent<HTMLElement>,composing=false,multiline=false):boolean{
  return event.key==='Enter'&&!event.repeat&&!composing&&!event.nativeEvent.isComposing&&event.keyCode!==229&&
    !event.altKey&&!event.metaKey&&!event.shiftKey&&(multiline?event.ctrlKey:!event.ctrlKey);
}
