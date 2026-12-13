import {observePublicMovement, publicMovementMemory, type PublicState, type Side} from '../../game/engine';
import {inferAssignments} from '../jointBelief';

export function movementDisclosure(view:PublicState,mover:Side,deadline:number) {
  const memory=publicMovementMemory(view,mover,deadline);
  if(!memory) return;
  const count=(pieces:typeof memory.pieces)=>inferAssignments(
    Object.fromEntries(Object.entries(pieces).map(([id,piece])=>[id,piece.mask])),[],undefined,972,deadline).total;
  const before=count(memory.pieces);
  if(!before) return;
  return (next:PublicState)=>{
    if(performance.now()>=deadline||next.history.length!==view.history.length+1) return;
    const after=count(observePublicMovement(memory,view,next,mover).pieces);
    if(after>0&&after<=before) return Math.log2(before/after);
  };
}
