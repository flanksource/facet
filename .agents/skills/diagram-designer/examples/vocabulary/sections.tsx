import type { ReactNode } from "react";
import { VOCABULARY_CATALOG } from "./catalog";
import { BoxStyles, BoxColors, BoxTones, BoxDensities, BoxTagVariants, LineStyles, LineColors, LineDensities } from "./boxes-and-lines";
import { CanvasBackgrounds, CanvasFrames, ContainerStyles, ContainerColors, ContainerDensities, ActorStyles, ActorColors, ActorDensities } from "./canvas-containers-actors";
import { RailStyles, CalloutStyles, RailTypes, RailColors } from "./rails-and-callouts";
import { ProtocolInterfaces, ProtocolFlows, ArchitectureElements } from "./protocols-and-elements";
import { AuthorizationModels } from "./authorization";

export const VOCABULARY_SECTIONS = {
  "box-styles": BoxStyles, "box-colors": BoxColors, "box-tones": BoxTones, "box-density": BoxDensities, "box-tags": BoxTagVariants,
  "line-styles": LineStyles, "line-colors": LineColors, "line-density": LineDensities,
  "protocol-interfaces": ProtocolInterfaces, "protocol-flows": ProtocolFlows, "architecture-elements": ArchitectureElements,
  "authorization-models": AuthorizationModels,
  "canvas-backgrounds": CanvasBackgrounds, "canvas-frames": CanvasFrames,
  "container-styles": ContainerStyles, "container-colors": ContainerColors, "container-density": ContainerDensities,
  "actor-styles": ActorStyles, "actor-colors": ActorColors, "actor-density": ActorDensities,
  "rail-styles": RailStyles, "callout-styles": CalloutStyles, "rail-types": RailTypes, "rail-colors": RailColors,
} satisfies Record<(typeof VOCABULARY_CATALOG)[number]["key"], () => ReactNode>;
