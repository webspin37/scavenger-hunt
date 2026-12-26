export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "16.8"
  }
  public: {
    Tables: {
      hunt: {
        Row: {
          active_minutes: number
          ended_at: string | null
          grace_minutes: number
          hunt_id: number
          paused_at: string | null
          paused_ms: number
          started_at: string | null
          strategy_minutes: number
        }
        ComputedFields: never
        Insert: {
          active_minutes?: number
          ended_at?: string | null
          grace_minutes?: number
          hunt_id?: number
          paused_at?: string | null
          paused_ms?: number
          started_at?: string | null
          strategy_minutes?: number
        }
        Update: {
          active_minutes?: number
          ended_at?: string | null
          grace_minutes?: number
          hunt_id?: number
          paused_at?: string | null
          paused_ms?: number
          started_at?: string | null
          strategy_minutes?: number
        }
        Relationships: []
      }
      irl_receipts: {
        Row: {
          fk_item_id: string
          fk_team_id: string
          receipt_id: string
          received_at: string
          received_by: string
        }
        ComputedFields: never
        Insert: {
          fk_item_id: string
          fk_team_id: string
          receipt_id?: string
          received_at: string
          received_by: string
        }
        Update: {
          fk_item_id?: string
          fk_team_id?: string
          receipt_id?: string
          received_at?: string
          received_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "irl_receipts_fk_item_id_fkey"
            columns: ["fk_item_id"]
            isOneToOne: false
            referencedRelation: "items"
            referencedColumns: ["item_id"]
          },
          {
            foreignKeyName: "irl_receipts_fk_team_id_fkey"
            columns: ["fk_team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["team_id"]
          },
          {
            foreignKeyName: "irl_receipts_received_by_fkey"
            columns: ["received_by"]
            isOneToOne: false
            referencedRelation: "judges"
            referencedColumns: ["judge_id"]
          },
        ]
      }
      items: {
        Row: {
          item_id: string
          item_name: string
          item_points: number
          item_type: Database["public"]["Enums"]["item_type"]
          sort_by: number
        }
        ComputedFields: never
        Insert: {
          item_id?: string
          item_name: string
          item_points: number
          item_type?: Database["public"]["Enums"]["item_type"]
          sort_by?: number
        }
        Update: {
          item_id?: string
          item_name?: string
          item_points?: number
          item_type?: Database["public"]["Enums"]["item_type"]
          sort_by?: number
        }
        Relationships: []
      }
      judges: {
        Row: {
          judge_id: string
          judge_name: string | null
        }
        ComputedFields: never
        Insert: {
          judge_id?: string
          judge_name?: string | null
        }
        Update: {
          judge_id?: string
          judge_name?: string | null
        }
        Relationships: []
      }
      players: {
        Row: {
          fk_team_id: string
          player_id: string
          player_name: string
        }
        ComputedFields: never
        Insert: {
          fk_team_id: string
          player_id?: string
          player_name: string
        }
        Update: {
          fk_team_id?: string
          player_id?: string
          player_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "users_fk_team_id_fkey"
            columns: ["fk_team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["team_id"]
          },
        ]
      }
      settings: {
        Row: {
          judge_pin: string
          settings_id: number
        }
        ComputedFields: never
        Insert: {
          judge_pin: string
          settings_id?: number
        }
        Update: {
          judge_pin?: string
          settings_id?: number
        }
        Relationships: []
      }
      submissions: {
        Row: {
          created_at: string
          fk_item_id: string
          fk_last_judge_id: string | null
          fk_player_id: string
          fk_team_id: string
          kind: Database["public"]["Enums"]["submission_kind"]
          last_modified: string | null
          media_path: string | null
          rejection_reason: string | null
          revision: string
          submission_id: string
          submission_status: Database["public"]["Enums"]["submission_status"]
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fk_item_id: string
          fk_last_judge_id?: string | null
          fk_player_id: string
          fk_team_id: string
          kind: Database["public"]["Enums"]["submission_kind"]
          last_modified?: string | null
          media_path?: string | null
          rejection_reason?: string | null
          revision?: string
          submission_id?: string
          submission_status?: Database["public"]["Enums"]["submission_status"]
        }
        Update: {
          created_at?: string
          fk_item_id?: string
          fk_last_judge_id?: string | null
          fk_player_id?: string
          fk_team_id?: string
          kind?: Database["public"]["Enums"]["submission_kind"]
          last_modified?: string | null
          media_path?: string | null
          rejection_reason?: string | null
          revision?: string
          submission_id?: string
          submission_status?: Database["public"]["Enums"]["submission_status"]
        }
        Relationships: [
          {
            foreignKeyName: "submissions_fk_item_id_fkey"
            columns: ["fk_item_id"]
            isOneToOne: false
            referencedRelation: "items"
            referencedColumns: ["item_id"]
          },
          {
            foreignKeyName: "submissions_fk_last_judge_id_fkey"
            columns: ["fk_last_judge_id"]
            isOneToOne: false
            referencedRelation: "judges"
            referencedColumns: ["judge_id"]
          },
          {
            foreignKeyName: "submissions_fk_player_id_fk_team_id_fkey"
            columns: ["fk_player_id", "fk_team_id"]
            isOneToOne: false
            referencedRelation: "players"
            referencedColumns: ["player_id", "fk_team_id"]
          },
          {
            foreignKeyName: "submissions_fk_team_id_fkey"
            columns: ["fk_team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["team_id"]
          },
        ]
      }
      teams: {
        Row: {
          created_at: string
          team_id: string
          team_join_code: string
          team_name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          team_id?: string
          team_join_code: string
          team_name: string
        }
        Update: {
          created_at?: string
          team_id?: string
          team_join_code?: string
          team_name?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      check_off_team_item: {
        Args: { p_expected_revision?: string; p_item_id: string }
        Returns: {
          previous_kind: Database["public"]["Enums"]["submission_kind"]
          previous_path: string
        }[]
      }
      hunt_state: {
        Args: Record<PropertyKey, never>
        Returns: {
          active_minutes: number
          ended_at: string
          grace_minutes: number
          paused_at: string
          paused_ms: number
          server_now: string
          started_at: string
          strategy_minutes: number
        }[]
      }
      hunt_submissions_open: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      is_judge: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_member: { Args: Record<PropertyKey, never>; Returns: boolean }
      join_team: {
        Args: { p_code: string; p_player_name: string }
        Returns: undefined
      }
      judge_login: { Args: { p_pin: string }; Returns: boolean }
      my_team_id: { Args: Record<PropertyKey, never>; Returns: string }
      replace_team_photo: {
        Args: {
          p_expected_revision?: string
          p_expected_started_at: string
          p_item_id: string
          p_kind: Database["public"]["Enums"]["submission_kind"]
          p_media_path: string
        }
        Returns: {
          previous_kind: Database["public"]["Enums"]["submission_kind"]
          previous_path: string
        }[]
      }
    }
    Enums: {
      item_type: "IRL" | "Photo" | "Video" | "Any"
      submission_kind: "photo" | "video" | "checkoff"
      submission_status: "Submitted" | "Approved" | "Rejected"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      item_type: ["IRL", "Photo", "Video", "Any"],
      submission_kind: ["photo", "video", "checkoff"],
      submission_status: ["Submitted", "Approved", "Rejected"],
    },
  },
} as const
