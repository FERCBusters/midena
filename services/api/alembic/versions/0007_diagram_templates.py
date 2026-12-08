"""Diagram templates

Revision ID: 0007_diagram_templates
Revises: 0006_diagram_drafts
Create Date: 2026-12-08

Templates are starting points for new diagrams that each installation
manages (the template.manage permission). Three starter templates are
seeded: an approval flowchart, a sign-in sequence diagram and a small BPMN
process. Seeds carry no preview SVG; the browser draws them.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0007_diagram_templates"
down_revision: Union[str, None] = "0006_diagram_drafts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

APPROVAL_FLOWCHART = """flowchart TD
    Start(["Request submitted"])
    Review{"Approve the request?"}
    Approved["Carry out the request"]
    Rejected["Tell the requester why"]
    Done(["Closed"])
    Start --> Review
    Review -->|Approve| Approved
    Review -->|Reject| Rejected
    Approved --> Done
    Rejected --> Done
"""

SIGN_IN_SEQUENCE = """title Sign-in
participant Browser
participant Application
participant Directory
Browser->Application: Username and password
Application->Directory: Check the password
Directory-->Application: Password accepted
Application-->Browser: Ask for the second factor
Browser->Application: One-time code
Application-->Browser: Session started
"""

SIMPLE_PROCESS_BPMN = """<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  id="Definitions_Template" targetNamespace="https://midena.example.com/schema/bpmn">
  <bpmn:process id="Process_1" isExecutable="false">
    <bpmn:startEvent id="StartEvent_1" name="Start">
      <bpmn:outgoing>Flow_1</bpmn:outgoing>
    </bpmn:startEvent>
    <bpmn:task id="Task_1" name="Do the work">
      <bpmn:incoming>Flow_1</bpmn:incoming>
      <bpmn:outgoing>Flow_2</bpmn:outgoing>
    </bpmn:task>
    <bpmn:endEvent id="EndEvent_1" name="Done">
      <bpmn:incoming>Flow_2</bpmn:incoming>
    </bpmn:endEvent>
    <bpmn:sequenceFlow id="Flow_1" sourceRef="StartEvent_1" targetRef="Task_1" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="Task_1" targetRef="EndEvent_1" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Process_1">
      <bpmndi:BPMNShape id="StartEvent_1_di" bpmnElement="StartEvent_1">
        <dc:Bounds x="152" y="102" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_1_di" bpmnElement="Task_1">
        <dc:Bounds x="240" y="80" width="100" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="EndEvent_1_di" bpmnElement="EndEvent_1">
        <dc:Bounds x="392" y="102" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Flow_1_di" bpmnElement="Flow_1">
        <di:waypoint x="188" y="120" />
        <di:waypoint x="240" y="120" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_2_di" bpmnElement="Flow_2">
        <di:waypoint x="340" y="120" />
        <di:waypoint x="392" y="120" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
"""

# Fixed identifiers, so every installation names its starters alike.
SEEDS = (
    (
        "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01",
        "Approval flow",
        "A request reviewed once, with approve and reject paths.",
        "flowchart",
        APPROVAL_FLOWCHART,
    ),
    (
        "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a02",
        "Sign-in sequence",
        "A browser signing in with a password and a second factor.",
        "sequence",
        SIGN_IN_SEQUENCE,
    ),
    (
        "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a03",
        "Simple process",
        "A start event, one task and an end event.",
        "bpmn",
        SIMPLE_PROCESS_BPMN,
    ),
)


def upgrade() -> None:
    op.create_table(
        "diagram_templates",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("diagram_type", sa.String(length=32), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False),
        sa.Column("svg_xml", sa.Text(), nullable=True),
        sa.Column("created_by_user_id", sa.UUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "diagram_type IN ('bpmn', 'sequence', 'flowchart')",
            name="ck_diagram_templates_type",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_user_id"], ["users.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_diagram_templates_diagram_type",
        "diagram_templates",
        ["diagram_type"],
        unique=False,
    )
    insert = sa.text(
        "INSERT INTO diagram_templates"
        " (id, name, description, diagram_type, source_text, svg_xml,"
        " created_by_user_id, created_at, updated_at)"
        " VALUES (CAST(:id AS uuid), :name, :description, :diagram_type,"
        " :source_text, NULL, NULL, timezone('utc', now()),"
        " timezone('utc', now()))"
    )
    for template_id, name, description, diagram_type, source_text in SEEDS:
        op.execute(
            insert.bindparams(
                id=template_id,
                name=name,
                description=description,
                diagram_type=diagram_type,
                source_text=source_text,
            )
        )


def downgrade() -> None:
    op.drop_index("ix_diagram_templates_diagram_type", table_name="diagram_templates")
    op.drop_table("diagram_templates")
